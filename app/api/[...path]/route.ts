import { after, type NextRequest } from 'next/server';
import { timingSafeEqual } from 'node:crypto';
import { asSystem, asUser, callFn } from '@/lib/db';
import { ApiError } from '@/lib/errors';
import { changeCredentials, demoMode, endSession, getUser, login, register, startSession, verifyPin, type User } from '@/lib/auth';
import { ensurePdf } from '@/lib/pdf';
import { flushPush, tick } from '@/lib/push';
import { matchScans, payrollCsv, readRosterFile, readScanFile, rosterXlsx, sumPay } from '@/lib/sheets';
import { parseMonth } from '@/lib/format';
import { countShifts, shiftCountCsv } from '@/lib/shift-count';

export const maxDuration = 60;

type Ctx = { req: NextRequest; user: User; p: string[]; b: Record<string, any>; key: string | null };
type Handler = (c: Ctx) => Promise<unknown>;

// ---------------------------------------------------------------- ตรวจค่าที่รับเข้ามา
const bad = (m: string): never => { throw new ApiError(422, m); };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuid = (v: unknown) => (typeof v === 'string' && UUID.test(v) ? v : bad('รหัสรายการไม่ถูกต้อง')) as string;
const date = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d\d-\d\d$/.test(v) && !isNaN(Date.parse(v)) ? v : bad('วันที่ไม่ถูกต้อง')) as string;
const optDate = (v: unknown) => (v == null || v === '' ? null : date(v));
const text = (v: unknown, max: number, label: string, required = true) => {
  const s = typeof v === 'string' ? v.trim() : '';
  if (required && !s) bad(`ใส่${label}`);
  if (s.length > max) bad(`${label}ยาวเกิน ${max} ตัวอักษร`);
  return s;
};
const oneOf = <T extends string>(v: unknown, xs: readonly T[], label: string) => (xs.includes(v as T) ? (v as T) : bad(`${label}ไม่ถูกต้อง`)) as T;
const num = (v: unknown, lo: number, hi: number, label: string) => {
  const n = typeof v === 'number' ? v : Number(v === '' || v == null ? NaN : v);
  return Number.isFinite(n) && n >= lo && n <= hi ? n : (bad(`${label}ต้องอยู่ระหว่าง ${lo}–${hi}`) as number);
};
const int = (v: unknown, lo: number, hi: number, label: string) => { const n = num(v, lo, hi, label); return Number.isInteger(n) ? n : (bad(`${label}ต้องเป็นจำนวนเต็ม`) as number); };
const monthStart = (v: unknown) => (parseMonth(v) === v ? `${v}-01` : bad('เดือนไม่ถูกต้อง')) as string;

const newPassword = (v: unknown) => (typeof v === 'string' && v.length >= 10 && v.length <= 200 ? v : bad('รหัสผ่านต้องยาวอย่างน้อย 10 ตัวอักษร')) as string;
const newPin = (v: unknown) => {
  if (typeof v !== 'string' || !/^\d{6}$/.test(v)) return bad('PIN ต้องเป็นตัวเลข 6 หลัก') as string;
  if (/^(\d)\1{5}$/.test(v) || '01234567890'.includes(v) || '09876543210'.includes(v)) bad('PIN นี้เดาง่ายเกินไป');
  return v;
};
// ปลายทางแจ้งเตือนมาจากเบราว์เซอร์ จำกัดเฉพาะผู้ให้บริการจริง กันการหลอกให้เซิร์ฟเวอร์ยิงไปที่อื่น
const PUSH_HOST = /(^|\.)(fcm\.googleapis\.com|push\.services\.mozilla\.com|push\.apple\.com|notify\.windows\.com)$/;

const EMP = ['civil_servant', 'moph_employee', 'gov_employee', 'permanent', 'temporary', 'contract'] as const;
const CATS = ['day', 'evening', 'night', 'incharge', 'holiday', 'ot'] as const;
const SHIFT_RULE_CODES = Array.from({ length: 16 }, (_, i) => `W-${String(i + 1).padStart(2, '0')}`);
const optInt = (v: unknown, lo: number, hi: number, label: string) => (v === '' || v == null ? '' : int(v, lo, hi, label));
const baseUrl = (req: NextRequest) => process.env.APP_URL?.replace(/\/$/, '') || req.nextUrl.origin;
const isHttps = (req: NextRequest) => (process.env.APP_URL ?? req.nextUrl.origin).startsWith('https:');
const file = (body: Buffer | string, type: string, name: string, inline = false) =>
  new Response(body as BodyInit, { headers: { 'content-type': type, 'content-disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(name)}`, 'cache-control': 'private, no-store' } });

async function withPin(c: Ctx, fn: string, args: unknown[]) {
  await verifyPin(c.user.id, c.b.pin);
  return callFn(c.user.id, fn, args);
}

/** ลงประกาศและเก็บรายละเอียดเหตุผลใน transaction เดียวกัน */
async function post(c: Ctx, fn: 'publish_listing', args: unknown[]) {
  const detail = text(c.b.detail, 300, 'รายละเอียดเหตุผล', false);
  return asUser(c.user.id, async (q) => {
    const [{ r }] = await q(`select app.${fn}(${args.map((_, i) => `$${i + 1}`).join(', ')}) r`, args);
    if (detail) await q('select app.add_reason_detail($1, $2)', [r.id, detail]);
    return r;
  });
}

async function afterApprove(c: Ctx, listing: string) {
  const url = baseUrl(c.req);
  after(async () => {
    const [d] = await asSystem((q) => q(`select id from app.documents where listing_id = $1 and status = 'final' and pdf is null`, [listing]));
    if (d) await ensurePdf(d.id, url).catch((e) => console.error('pdf', e.message)); // สร้างไม่สำเร็จจะลองใหม่ตอนกดดาวน์โหลด
  });
}

// ---------------------------------------------------------------- เส้นทางที่ไม่ต้องล็อกอิน
async function runCron({ req }: Pick<Ctx, 'req'>) {
  const want = Buffer.from(`Bearer ${process.env.CRON_SECRET ?? ''}`), got = Buffer.from(req.headers.get('authorization') ?? '');
  if (!process.env.CRON_SECRET || want.length !== got.length || !timingSafeEqual(want, got)) throw new ApiError(401, 'ไม่ได้รับอนุญาต');
  return tick();
}

const PUBLIC: Record<string, (c: Omit<Ctx, 'user'>) => Promise<unknown>> = {
  'POST auth/login': async ({ b, req }) => {
    const id = await login(text(b.employeeNo, 40, 'รหัสพนักงาน'), text(b.password, 200, 'รหัสผ่าน'));
    await startSession(id, b.shared === true, isHttps(req));
    return { ok: true };
  },
  'POST auth/register': async ({ b, req }) => {
    if (b.privacy !== true) bad('อ่านและรับทราบประกาศความเป็นส่วนตัวก่อน');
    const password = newPassword(b.password), pin = newPin(b.pin);
    const id = await register({ invite: text(b.invite, 20, 'รหัสเชิญ'), employeeNo: text(b.employeeNo, 40, 'รหัสพนักงาน'), fullName: text(b.fullName, 120, 'ชื่อ-สกุล'), nickname: text(b.nickname, 40, 'ชื่อเล่น', false), password, pin });
    await startSession(id, false, isHttps(req));
    return { ok: true };
  },
  'POST auth/demo': async ({ b, req }) => {
    if (!demoMode()) throw new ApiError(404, 'ไม่พบเส้นทางนี้');
    await endSession();
    await startSession(uuid(b.userId), false, isHttps(req));
    return { ok: true };
  },
  'GET cron': runCron, // Vercel เรียกด้วย GET
  'POST cron': runCron,
};

// ---------------------------------------------------------------- เส้นทางของสมาชิก สิทธิ์จริงตรวจซ้ำในฐานข้อมูลทุกครั้ง
const ROUTES: Record<string, Handler> = {
  'GET me/roster': async ({ user }) => ({
    name: user.nickname ?? user.full_name, fetchedAt: new Date().toISOString(),
    shifts: await asUser(user.id, (q) => q(`select e.duty_date, t.code, t.name, t.pay_category, e.is_incharge, lower(e.period) starts_at, upper(e.period) ends_at
      from app.roster_entries e join app.shift_templates t on t.id = e.shift_template_id
      where e.user_id = $1 and e.is_active and upper(e.period) > now() and e.duty_date < app.today() + 45 order by e.period`, [user.id])),
  }),
  'POST me/notifications/read': ({ user, b }) => (b.id ? callFn(user.id, 'mark_notification_read', [uuid(b.id)]) : callFn(user.id, 'mark_notifications_read', [])),
  'POST me/notify-scope': ({ user, b }) => callFn(user.id, 'set_notify_scope', [oneOf(b.scope, ['eligible', 'urgent', 'daily', 'off'], 'ตัวเลือก')]),
  'POST me/push': ({ user, b }) => {
    if (user.shared_device) bad('เครื่องส่วนกลางเปิดแจ้งเตือนไม่ได้');
    const url = text(b.endpoint, 1000, 'endpoint');
    const u = URL.canParse(url) ? new URL(url) : null;
    if (u?.protocol !== 'https:' || u.port || !PUSH_HOST.test(u.hostname)) bad('เบราว์เซอร์นี้ใช้บริการแจ้งเตือนที่ระบบไม่รองรับ');
    return callFn(user.id, 'save_push', [url, text(b.keys?.p256dh, 200, 'คีย์'), text(b.keys?.auth, 100, 'คีย์')]);
  },
  'POST me/credentials': async ({ user, b }) => {
    const password = b.password ? newPassword(b.password) : null, pin = b.pin ? newPin(b.pin) : null;
    if (!password && !pin) bad('ใส่รหัสผ่านใหม่หรือ PIN ใหม่');
    await changeCredentials(user.id, text(b.current, 200, 'รหัสผ่านปัจจุบัน'), password, pin);
    return { ok: true };
  },
  'POST me/push/remove': ({ user, b }) => callFn(user.id, 'delete_push', [text(b.endpoint, 1000, 'endpoint')]),

  'POST listings': (c) => { const { b, key } = c; return post(c, 'publish_listing', [uuid(b.entryId), oneOf(b.kind, ['swap', 'cover'], 'ประเภท'),
    oneOf(b.reason, ['personal', 'family', 'study', 'sick', 'other'], 'เหตุผล'), Array.isArray(b.wantedDates) && b.wantedDates.length ? b.wantedDates.slice(0, 62).map(date) : null, key]); },
  'POST listings/:id/accept': (c) => withPin(c, 'accept_listing', [uuid(c.p[0]), c.b.offeredEntryId ? uuid(c.b.offeredEntryId) : null, c.key]),
  'POST listings/:id/sign': (c) => withPin(c, 'sign_listing', [uuid(c.p[0])]),
  'POST listings/:id/decline': ({ user, p }) => callFn(user.id, 'decline_taker', [uuid(p[0])]),
  'POST listings/:id/withdraw': ({ user, p }) => callFn(user.id, 'withdraw_listing', [uuid(p[0])]),
  'POST listings/:id/approve': async (c) => { const r = await withPin(c, 'decide_listing', [uuid(c.p[0]), true, text(c.b.reason, 300, 'เหตุผล', false) || null]); await afterApprove(c, c.p[0]); return r; },
  'POST listings/:id/reject': (c) => withPin(c, 'decide_listing', [uuid(c.p[0]), false, text(c.b.reason, 300, 'เหตุผล')]),
  'POST listings/:id/provisional-approve': (c) => withPin(c, 'provisional_approve', [uuid(c.p[0]), text(c.b.reason, 300, 'เหตุผล', false) || null]),
  'POST listings/:id/cancel-request': ({ user, p, b }) => callFn(user.id, 'request_cancel', [uuid(p[0]), text(b.reason, 300, 'เหตุผล')]),
  'POST listings/:id/cancel-approve': (c) => withPin(c, 'decide_cancel', [uuid(c.p[0]), true, null]),
  'POST listings/:id/cancel-deny': (c) => withPin(c, 'decide_cancel', [uuid(c.p[0]), false, text(c.b.reason, 300, 'เหตุผล', false)]),

  'GET documents/:id/pdf': async ({ user, p, req }) => {
    const [d] = await asUser(user.id, (q) => q('select id, doc_no from app.documents where id = $1', [uuid(p[0])])); // RLS ตัดสินว่าเห็นหรือไม่
    if (!d) throw new ApiError(404, 'ไม่พบเอกสาร');
    return file(await ensurePdf(d.id, baseUrl(req)), 'application/pdf', `${d.doc_no}.pdf`, true);
  },

  'POST ward/roster/cell': ({ user, b }) => callFn(user.id, 'edit_roster', [uuid(b.userId), date(b.date),
    JSON.stringify((Array.isArray(b.codes) ? b.codes : []).slice(0, 4).map((c: any) => ({ code: text(c.code, 10, 'รหัสผลัด'), incharge: c.incharge === true }))), text(b.reason, 300, 'เหตุผล', false) || null]),
  'POST ward/attendance': ({ user, b }) => callFn(user.id, 'mark_attendance', [uuid(b.entryId), oneOf(b.status, ['scheduled', 'worked', 'absent'], 'สถานะ')]),
  'POST ward/confirm': (c) => withPin(c, 'confirm_shifts', [c.user.ward_id, monthStart(c.b.month), null]),
  // ตรวจไฟล์เครื่องสแกนก่อน แล้วส่งไฟล์เดิมพร้อม commit=1 เพื่อยืนยันเฉพาะเวรที่ตรง
  'POST ward/scans': async ({ user, req }) => {
    need(user, 'ward_head');
    if (Number(req.headers.get('content-length') ?? 0) > 3_000_000) bad('ไฟล์ใหญ่เกิน 2 MB');
    const form = await req.formData(), f = form.get('file'), month = monthStart(form.get('month'));
    if (!(f instanceof File)) return bad('เลือกไฟล์ก่อน');
    const { people, entries } = await asUser(user.id, async (q) => ({
      people: await q('select id, employee_no, coalesce(nickname, full_name) name from app.users where ward_id = $1', [user.ward_id]),
      entries: await q(`select e.id, e.user_id, e.duty_date, t.name, t.code, lower(e.period) s, upper(e.period) f, e.duty_status, upper(e.period) <= now() ended,
          exists (select 1 from app.leave_records l where l.user_id = e.user_id and e.duty_date between l.starts_on and l.ends_on) on_leave
        from app.roster_entries e join app.shift_templates t on t.id = e.shift_template_id where e.ward_id = $1 and e.is_active and app.month_of(e.duty_date) = $2`, [user.ward_id, month]),
    }));
    const { scans, issues } = await readScanFile(f as File, people);
    if (!scans.length) return { ok: false, issues, matched: 0, missing: [], extra: [] };
    const r = matchScans(entries, scans), name = new Map(people.map((p) => [p.id, p.name as string]));
    const inMonth = r.extra.filter((x) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bangkok' }).format(x.at).startsWith(month.slice(0, 7)));
    const out = { ok: true, issues, matched: r.matched.length, missing: r.missing.map((e) => ({ name: name.get(e.user_id), date: e.duty_date, shift: e.name, why: e.why })),
      extra: inMonth.map((x) => ({ name: name.get(x.user_id), at: new Date(x.at).toISOString() })) };
    if (form.get('commit') !== '1') return out;
    return { ...out, committed: true, ...(await callFn(user.id, 'confirm_shifts', [user.ward_id, month, r.matched])) };
  },
  'POST ward/roster/lock': (c) => withPin(c, 'lock_month', [c.user.ward_id, monthStart(c.b.month), c.b.confirmRest === true]),
  'POST ward/roster/import': async ({ user, req }) => {
    if (Number(req.headers.get('content-length') ?? 0) > 3_000_000) bad('ไฟล์ใหญ่เกิน 2 MB');
    const form = await req.formData(), f = form.get('file'), month = monthStart(form.get('month')), commit = form.get('commit') === '1';
    if (!(f instanceof File)) bad('เลือกไฟล์ก่อน');
    const { people, codes } = await asUser(user.id, async (q) => ({
      people: await q(`select u.id, u.employee_no, u.full_name, exists (select 1 from app.roster_entries e where e.user_id = u.id and e.is_active and app.month_of(e.duty_date) = $2) in_roster
        from app.users u where u.ward_id = $1 and u.takes_shifts and u.status in ('active','pending','invited')`, [user.ward_id, month]),
      codes: (await q('select code from app.shift_templates where ward_id = $1 and is_active', [user.ward_id])).map((x) => x.code as string),
    }));
    const parsed = await readRosterFile(f as File, month.slice(0, 7), people, codes);
    if (parsed.issues.length) return { ok: false, issues: parsed.issues, missing: parsed.missing, people: parsed.rows.length };
    // dry-run = รันจริงใน transaction แล้วย้อนกลับ จึงเจอข้อผิดพลาดชุดเดียวกับตอนบันทึก
    // ตรวจกฎทั้งเดือนในตารางหลังนำเข้า: ข้อห้ามต้องแก้ในไฟล์ ข้อ "ต้องมีเหตุผล" บันทึกได้เมื่อใส่เหตุผล
    const reason = text(form.get('reason'), 300, 'เหตุผล', false);
    class Rollback extends Error { constructor(public r: any) { super(); } }
    try {
      const r = await asUser(user.id, async (q) => {
        const [x] = await q('select app.import_roster($1, $2, $3) r', [user.ward_id, month, JSON.stringify(parsed.rows)]);
        const rules = await q(`select c.*, coalesce(u.nickname, u.full_name) name from app.check_roster_month($1, $2) c left join app.users u on u.id = c.user_id
          where c.level in ('block','override','warn') order by case c.level when 'block' then 0 when 'override' then 1 else 2 end, c.duty_date, name`, [user.ward_id, month]);
        const out = { ...x.r, rules, blocks: rules.filter((h) => h.level === 'block').length, overrides: rules.filter((h) => h.level === 'override').length };
        if (!commit || out.blocks || (out.overrides && reason.length < 10)) throw new Rollback(out);
        if (out.overrides) await q('select app.note_import($1, $2, $3, $4)', [user.ward_id, month, reason, [...new Set(rules.filter((h) => h.level === 'override').map((h) => h.code))]]);
        return out;
      });
      return { ok: true, committed: true, changed: r.changed, rules: r.rules, people: parsed.rows.length, missing: parsed.missing, issues: [] };
    } catch (e: any) {
      if (e instanceof Rollback) return { ok: true, committed: false, changed: e.r.changed, rules: e.r.rules, blocks: e.r.blocks, overrides: e.r.overrides, people: parsed.rows.length, missing: parsed.missing, issues: [] };
      if (String(e.code).startsWith('SW') && e.code !== 'SW403') return { ok: false, issues: [{ row: null, name: '', message: e.message }], missing: parsed.missing, people: parsed.rows.length };
      throw e;
    }
  },
  'GET ward/roster/template.xlsx': async ({ user, req }) => {
    need(user, 'ward_head', 'scheduler');
    const m = parseMonth(req.nextUrl.searchParams.get('month'));
    return file(await rosterXlsx(user.id, user.ward_id, m, true), XLSX, `แบบตารางเวร-${m}.xlsx`);
  },
  'GET ward/exports/roster.xlsx': async ({ user, req }) => {
    need(user, 'ward_head', 'scheduler', 'finance');
    const m = parseMonth(req.nextUrl.searchParams.get('month'));
    return file(await rosterXlsx(user.id, user.ward_id, m), XLSX, `ตารางเวรจริง-${m}.xlsx`);
  },
  'GET ward/exports/shift-count.csv': async ({ user, req }) => {
    need(user, 'ward_head', 'scheduler', 'finance');
    const m = parseMonth(req.nextUrl.searchParams.get('month'));
    return file(shiftCountCsv(await asUser(user.id, (q) => countShifts(q, user.ward_id, m))), 'text/csv; charset=utf-8', `จำนวนเวร-${m}.csv`);
  },
  'GET ward/exports/payroll.csv': async ({ user, req }) => {
    need(user, 'ward_head', 'finance');
    const m = parseMonth(req.nextUrl.searchParams.get('month'));
    const rows = await asUser(user.id, async (q) => {
      const [l] = await q('select locked_at from app.roster_months where ward_id = $1 and month = $2', [user.ward_id, m + '-01']);
      if (!l?.locked_at) bad('ส่งออกสรุปเบิกได้หลังล็อกเดือนแล้ว');
      return sumPay(await q('select * from app.ward_pay_lines($1, $2)', [user.ward_id, m + '-01']),
        await q('select id, employee_no, full_name, employment_type, funding_source, position from app.users where ward_id = $1 order by employment_type, employee_no', [user.ward_id]));
    });
    return file(payrollCsv(rows), 'text/csv; charset=utf-8', `สรุปเบิก-${m}.csv`);
  },

  'POST ward/members': ({ user, b }) => {
    const j: Record<string, unknown> = {};
    if ('employee_no' in b) j.employee_no = text(b.employee_no, 40, 'รหัสพนักงาน');
    if ('full_name' in b) j.full_name = text(b.full_name, 120, 'ชื่อ-สกุล');
    if ('nickname' in b) j.nickname = text(b.nickname, 40, 'ชื่อเล่น', false);
    if ('funding_source' in b) j.funding_source = text(b.funding_source, 60, 'แหล่งเงิน', false);
    if ('position' in b) j.position = oneOf(b.position, ['RN', 'PN', 'NA'], 'ตำแหน่ง');
    if ('employment_type' in b) j.employment_type = oneOf(b.employment_type, EMP, 'ประเภทการจ้าง');
    if ('status' in b) j.status = oneOf(b.status, ['active', 'suspended', 'left'], 'สถานะ');
    for (const k of ['can_be_incharge', 'is_senior', 'is_orientation']) if (k in b) j[k] = b[k] === true;
    return asUser(user.id, async (q) => {
      const [{ r }] = await q('select app.save_member($1, $2, $3) r', [user.ward_id, b.id ? uuid(b.id) : null, JSON.stringify(j)]);
      if ('takes_shifts' in b) await q('select app.set_takes_shifts($1, $2)', [r.id, b.takes_shifts === true]);
      return r;
    });
  },
  'POST ward/members/decide': ({ user, b }) => callFn(user.id, 'decide_member', [uuid(b.id), b.approve === true]),
  'POST ward/members/reset': (c) => withPin(c, 'reset_account', [uuid(c.b.id)]),
  'POST ward/roles': ({ user, b }) => callFn(user.id, 'grant_role', [uuid(b.userId), oneOf(b.role, ['ward_head', 'scheduler', 'finance'], 'สิทธิ์'), optDate(b.from), optDate(b.to)]),
  'POST ward/roles/revoke': ({ user, b }) => callFn(user.id, 'revoke_role', [uuid(b.id)]),
  'POST ward/invite': ({ user }) => callFn(user.id, 'rotate_invite', [user.ward_id]),
  'POST ward/leaves': ({ user, b }) => callFn(user.id, 'add_leave', [uuid(b.userId), oneOf(b.type, ['sick', 'personal', 'vacation', 'training', 'other'], 'ประเภทวันลา'), date(b.from), date(b.to)]),
  'POST ward/leaves/remove': ({ user, b }) => callFn(user.id, 'delete_leave', [uuid(b.id)]),
  'POST ward/settings': ({ user, b }) => callFn(user.id, 'save_ward', [user.ward_id, JSON.stringify({
    night_rule: oneOf(b.night_rule, ['same_day', 'previous_day'], 'วิธีนับวันเวรดึก'), min_notice_hours: int(b.min_notice_hours, 0, 720, 'แจ้งล่วงหน้า'),
    sign_timeout_hours: int(b.sign_timeout_hours, 1, 168, 'เวลาลงนาม'), provisional_days: int(b.provisional_days, 1, 30, 'วันอนุมัติย้อนหลัง'),
    allow_head_take: b.allow_head_take === true, national_level: oneOf(b.national_level, ['warn', 'override', 'block'], 'ระดับเกณฑ์ระดับประเทศ'),
    ot_after_shifts: optInt(b.ot_after_shifts, 1, 62, 'จำนวนเวรก่อนนับ OT'),
    blocked_employment_types: (Array.isArray(b.blocked_employment_types) ? b.blocked_employment_types : []).map((x: unknown) => oneOf(x, EMP, 'ประเภทการจ้าง')),
  })]),
  'POST ward/shift-rules': ({ user, b }) => callFn(user.id, 'save_shift_rules', [user.ward_id, JSON.stringify((Array.isArray(b.rules) ? b.rules : []).slice(0, 16).map((r: any) => ({
    code: oneOf(r.code, SHIFT_RULE_CODES, 'รหัสกฎ'), enabled: r.enabled === true, severity: oneOf(r.severity, ['info', 'warn', 'override', 'block'], 'ระดับ'),
    params: Object.fromEntries(Object.entries(r.params && typeof r.params === 'object' ? r.params : {}).slice(0, 4).map(([k, v]) => [text(k, 20, 'ชื่อค่า'), v === '' || v == null ? null : int(v, 0, 744, 'ค่าของกฎ')])),
  })))]),
  'POST ward/rates': ({ user, b }) => callFn(user.id, 'save_rates', [user.ward_id, date(b.effective_from), JSON.stringify((Array.isArray(b.rates) ? b.rates : []).slice(0, 60).map((r: any) => ({
    employment_type: oneOf(r.employment_type, EMP, 'ประเภทการจ้าง'), pay_category: oneOf(r.pay_category, CATS, 'หมวด'), amount: num(r.amount, 0, 100000, 'อัตรา') })))]),
};
const LOGGED = ['accept', 'sign', 'approve', 'reject', 'provisional-approve'];
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
function need(u: User, ...roles: string[]) { if (!u.roles.some((r) => roles.includes(r))) throw new ApiError(403, 'คุณไม่มีสิทธิ์ทำรายการนี้'); }

function match(method: string, path: string[]): [Handler, string[]] | null {
  for (const k of Object.keys(ROUTES)) {
    const [m, pat] = k.split(' '), seg = pat.split('/');
    if (m !== method || seg.length !== path.length) continue;
    const params: string[] = [];
    if (seg.every((s, i) => (s.startsWith(':') ? (params.push(path[i]), true) : s === path[i]))) return [ROUTES[k], params];
  }
  return null;
}

async function handle(req: NextRequest, { params }: { params: Promise<{ path: string[] }> }) {
  const { path } = await params;
  try {
    const isCron = path.join('/') === 'cron';
    if (req.method !== 'GET' && !isCron) {
      // กัน CSRF: คุกกี้เป็น SameSite=Lax และคำขอที่แก้ข้อมูลต้องมาจากหน้าเว็บของเราเอง
      const origin = req.headers.get('origin');
      if (!origin || new URL(origin).host !== req.headers.get('host')) throw new ApiError(403, 'คำขอไม่ได้มาจากหน้าเว็บนี้');
    }
    let b: Record<string, any> = {};
    if (req.headers.get('content-type')?.startsWith('application/json')) {
      b = await req.json().catch(() => bad('รูปแบบข้อมูลไม่ถูกต้อง'));
      if (typeof b !== 'object' || b === null || Array.isArray(b)) bad('รูปแบบข้อมูลไม่ถูกต้อง');
    }
    const base = { req, b, p: [] as string[], key: req.headers.get('idempotency-key') };
    const pub = PUBLIC[`${req.method} ${path.join('/')}`];
    let out: unknown;
    if (pub) out = await pub(base);
    else if (req.method === 'POST' && path.join('/') === 'auth/logout') { await endSession(); out = { ok: true }; }
    else {
      const m = match(req.method, path);
      if (!m) throw new ApiError(404, 'ไม่พบเส้นทางนี้');
      const user = await getUser();
      if (!user) throw new ApiError(401, 'หมดเวลาใช้งาน เข้าสู่ระบบใหม่');
      if (user.status !== 'active') throw new ApiError(403, 'บัญชียังรอยืนยัน');
      out = await m[0]({ ...base, user, p: m[1] });
      if (LOGGED.includes(path[2]) && path[0] === 'listings' && UUID.test(path[1] ?? '')) after(() => asSystem((q) => q('select app._log_eval($1, $2, $3, null)', [path[2], path[1], user.id])).catch(() => {}));
      if (req.method === 'POST') after(() => flushPush().catch((e) => console.error('push', e.message)));
    }
    return out instanceof Response ? out : Response.json(out ?? { ok: true }, { headers: { 'cache-control': 'no-store' } });
  } catch (e: any) {
    if (e instanceof ApiError) return Response.json({ error: e.message, issues: e.issues }, { status: e.status });
    if (/^SW4\d\d$/.test(e?.code)) {
      let issues; try { issues = e.detail ? JSON.parse(e.detail) : undefined; } catch { /* ไม่มีรายละเอียด */ }
      // เก็บว่ากฎข้อไหนกันไว้ ให้หัวหน้าเห็นว่าข้อไหนติดบ่อย
      if (issues && LOGGED.includes(path[2]) && path[0] === 'listings' && UUID.test(path[1] ?? '')) {
        const u = await getUser().catch(() => null);
        if (u) after(() => asSystem((q) => q('select app._log_eval($1, $2, $3, $4)', [path[2], path[1], u.id, e.detail])).catch(() => {}));
      }
      return Response.json({ error: e.message, issues }, { status: Number(e.code.slice(2)) });
    }
    console.error(req.method, req.nextUrl.pathname, e);
    return Response.json({ error: 'ระบบขัดข้อง ลองใหม่อีกครั้ง' }, { status: 500 });
  }
}
export { handle as GET, handle as POST };
