// ข้อมูลจำลองทั้งหมดเป็นชื่อสมมติ ใช้เฉพาะฐานข้อมูลในเครื่อง ห้ามใส่ตารางเวรจริง
import { Client } from 'pg';
import { hashSecret } from '../lib/crypto.ts';

export const DEMO_PASSWORD = '12-34';
export const DEMO_PIN = '123456';
export const DEMO_INVITE = 'DEMO2570';

// รอบ 14 วัน: วางคน 14 คนเหลื่อมกันวันละหนึ่งตำแหน่งจะได้ ช 3 บ 3 ด 3 ทุกวัน และมีเวรควง บ-ด หนึ่งครั้งต่อรอบ
const RN_CYCLE = ['ช', 'ช', 'บ', 'บ', '', 'ด', 'ด', '', '', 'ช', 'บ', 'ด', '', ''];
const NA_CYCLE = ['ช', 'ช', 'บ', 'บ', '', 'ด', 'ด', ''];

/** เลือกคนที่เป็นหัวหน้าเวรได้ให้น้อยที่สุด โดยทุกผลัดมีอย่างน้อยหนึ่งคน */
function inchargeOffsets() {
  const masks = Array.from({ length: 1 << 14 }, (_, m) => m).sort((a, b) => bits(a) - bits(b));
  return masks.find((m) => Array.from({ length: 14 }, (_, d) => d).every((d) =>
    ['ช', 'บ', 'ด'].every((c) => RN_CYCLE.some((x, i) => x === c && m & (1 << ((d - i + 14) % 14))))))!;
}
const bits = (n: number) => n.toString(2).replaceAll('0', '').length;

const RN = [
  ['กนกวรรณ ใจงาม', 'กวาง'], ['ชลธิชา แสงทอง', 'แนน'], ['ณัฐพล วงศ์ดี', 'พล'], ['ธิดารัตน์ บุญมา', 'ฝน'], ['นภัสสร พรหมศรี', 'มิ้นท์'],
  ['ปิยะพร ศรีสุข', 'ปุ้ย'], ['พิมพ์ชนก รักษาดี', 'พิม'], ['ภัทรวดี ทองคำ', 'แพท'], ['มาลินี สุขใส', 'มด'], ['รุ่งนภา จันทร์แก้ว', 'รุ้ง'],
  ['วรัญญา นาคทอง', 'ออม'], ['ศิริพร อินทร์แปลง', 'อ้อ'], ['สุธิดา มณีรัตน์', 'ดา'], ['อรทัย คำแสน', 'อร'],
];
const NA = [['จันทนา ยิ้มแย้ม', 'จัน'], ['บุญเลิศ ขยันดี', 'เลิศ'], ['วิไล สายบัว', 'ไล'], ['สมหมาย แก้วตา', 'หมาย']];
const EMP = ['civil_servant', 'moph_employee', 'civil_servant', 'gov_employee', 'moph_employee', 'temporary', 'civil_servant'];

export async function seed(url: string) {
  const c = new Client({ connectionString: url });
  await c.connect();
  const q = async (sql: string, v: unknown[] = []) => (await c.query(sql, v)).rows;
  const as = (uid: string | null) => c.query(`select set_config('app.user_id', $1, false)`, [uid ?? '']);
  try {
    if ((await q('select 1 from app.hospitals limit 1')).length) return false;
    const [h] = await q(`insert into app.hospitals (code, name) values ('DEMO', 'โรงพยาบาลสาธิตเวร (ข้อมูลสมมติ)') returning id`);
    const ward = async (code: string, name: string, spec: boolean) =>
      (await q(`insert into app.wards (hospital_id, code, name, is_specialty) values ($1,$2,$3,$4) returning id`, [h.id, code, name, spec]))[0].id as string;
    const med = await ward('MEDM', 'อายุรกรรมชาย', false);
    const icu = await ward('ICU', 'ไอซียู', true);
    const er = await ward('ER', 'อุบัติเหตุและฉุกเฉิน', true);
    for (const w of [med, icu, er]) {
      await q(`insert into app.shift_templates (ward_id, code, name, start_time, end_time, pay_category, sort) values
        ($1,'ช','เช้า','08:00','16:00','day',1), ($1,'บ','บ่าย','16:00','00:00','evening',2), ($1,'ด','ดึก','00:00','08:00','night',3),
        ($1,'D12','กลางวัน 12 ชม.','08:00','20:00','day',4), ($1,'N12','กลางคืน 12 ชม.','20:00','08:00','night',5)`, [w]);
      // อัตราสมมติ ไม่ใช่อัตราตามระเบียบจริง
      await q(`insert into app.pay_rates (ward_id, employment_type, pay_category, amount, effective_from)
        select $1, e, p, a, '2026-01-01' from unnest(array['civil_servant','moph_employee','gov_employee','permanent','temporary']) e,
        (values ('day',0),('evening',300),('night',350),('incharge',50)) x(p,a)`, [w]);
    }
    await q(`insert into app.ward_invites values ($1, $2, now() + interval '30 days')`, [med, DEMO_INVITE]);

    const password = await hashSecret(DEMO_PASSWORD), pin = await hashSecret(DEMO_PIN);
    let no = 1000;
    const user = async (w: string, name: string, nick: string, f: Record<string, unknown> = {}, status = 'active') => {
      const [u] = await q(`insert into app.users (hospital_id, ward_id, employee_no, full_name, nickname, position, employment_type, can_be_incharge, is_senior, is_orientation, status, privacy_ack_at)
        values ($1,$2,$3,$4,$5,$6,$7,$8,$8,$9,$10, now()) returning id`,
        [h.id, w, String(++no), name, nick, f.position ?? 'RN', f.emp ?? 'civil_servant', f.senior ?? false, f.orient ?? false, status]);
      if (status !== 'invited') await q('insert into app.user_credentials (user_id, password_hash, pin_hash) values ($1,$2,$3)', [u.id, password, pin]);
      return u.id as string;
    };
    const role = (u: string, w: string, r: string) => q(`insert into app.user_roles (user_id, ward_id, role, valid_from) values ($1,$2,$3,'2026-01-01')`, [u, w, r]);

    const head = await user(med, 'สุภาวดี เกียรติคุณ', 'พี่แดง', { senior: true });
    await role(head, med, 'ward_head');
    const mask = inchargeOffsets();
    let orient = 0;
    const rns: string[] = [];
    for (const [i, [name, nick]] of RN.entries()) {
      const senior = !!(mask & (1 << i));
      rns.push(await user(med, `${name}`, nick, { emp: EMP[i % EMP.length], senior, orient: !senior && orient++ < 2 }));
    }
    const seniors = rns.filter((_, i) => mask & (1 << i));
    await role(seniors[1], med, 'scheduler');
    const nas: string[] = [];
    for (const [i, [name, nick]] of NA.entries()) nas.push(await user(med, name, nick, { position: 'NA', emp: i % 2 ? 'temporary' : 'permanent' }));
    const fin = await user(med, 'ประภาส บัญชีดี', 'พี่ภาส', { position: 'NA' });
    await role(fin, med, 'finance');
    await q('update app.users set takes_shifts = false where id = $1', [fin]);
    await user(med, 'เกศินี พึ่งมา', 'เกศ', {}, 'pending');
    await user(med, 'ธนพร วงศ์ไทย', 'ธัญ', {}, 'invited');
    for (const [w, n] of [[icu, 'ไอซียู'], [er, 'อีอาร์']] as const) {
      const hd = await user(w, `หัวหน้า ${n}`, `หัวหน้า${n}`, { senior: true });
      await role(hd, w, 'ward_head');
      const a = await user(w, `พยาบาล ${n}หนึ่ง`, `${n}1`, { senior: true });
      const b = await user(w, `พยาบาล ${n}สอง`, `${n}2`);
      await q('insert into app.user_competencies (user_id, ward_id, verified_by) select x, $1, $2 from unnest($3::uuid[]) x', [w, hd, [hd, a, b]]);
    }

    const [{ t: today }] = await q(`select app.today()::text t`);
    const ty = Number(today.slice(0, 4)), tm = Number(today.slice(5, 7));
    for (const y of [ty - 1, ty, ty + 1]) {
      for (const [md, name] of [['01-01', 'วันขึ้นปีใหม่'], ['04-06', 'วันจักรี'], ['04-13', 'สงกรานต์'], ['04-14', 'สงกรานต์'], ['04-15', 'สงกรานต์'],
        ['05-04', 'วันฉัตรมงคล'], ['07-28', 'วันเฉลิมพระชนมพรรษา ร.10'], ['08-12', 'วันแม่แห่งชาติ'], ['10-13', 'วันนวมินทรมหาราช'],
        ['10-23', 'วันปิยมหาราช'], ['12-05', 'วันพ่อแห่งชาติ'], ['12-10', 'วันรัฐธรรมนูญ'], ['12-31', 'วันสิ้นปี']])
        await q('insert into app.holidays values ($1,$2,$3)', [h.id, `${y}-${md}`, name]);
    }

    // ตารางเดือนที่แล้ว เดือนนี้ และเดือนหน้า ผ่านฟังก์ชันนำเข้าตัวเดียวกับที่เว็บใช้
    await as(head);
    for (const off of [-1, 0, 1]) {
      const first = new Date(Date.UTC(ty, tm - 1 + off, 1));
      const days = new Date(Date.UTC(ty, tm + off, 0)).getUTCDate();
      const abs = first.getTime() / 86400000;
      const row = (u: string, i: number, cycle: string[], step: number) => ({ user_id: u, days: {} as Record<string, { code: string; incharge: boolean }[]>, i, cycle, step });
      const rows = [...rns.map((u, i) => row(u, i, RN_CYCLE, 1)), ...nas.map((u, i) => row(u, i, NA_CYCLE, 2))];
      for (let d = 1; d <= days; d++) {
        const taken = new Set<string>();
        for (const r of rows) {
          const n = r.cycle.length, code = r.cycle[(((abs + d - r.i * r.step) % n) + n) % n];
          if (!code) continue;
          const incharge = r.cycle === RN_CYCLE && !!(mask & (1 << r.i)) && !taken.has(code);
          if (incharge) taken.add(code);
          r.days[d] = [{ code, incharge }];
        }
      }
      await q('select app.import_roster($1, $2, $3)', [med, first.toISOString().slice(0, 10), JSON.stringify(rows.map(({ user_id, days }) => ({ user_id, days })))]);
    }
    await q(`update app.roster_entries set duty_status = 'absent' where id in (select id from app.roster_entries where duty_date < app.today() - 25 and is_active order by duty_date, user_id limit 2)`);

    // ประกาศตัวอย่างครบทุกสถานะ เดินผ่านฟังก์ชันจริง
    let key = 0;
    const k = () => `seed-key-${String(++key).padStart(4, '0')}`;
    const used = new Set<string>();
    const reasons = ['personal', 'family', 'study', 'sick', 'other'];
    const attempt = async <T,>(fn: () => Promise<T>): Promise<T | null> => {
      await c.query('savepoint s');
      try { const r = await fn(); await c.query('release s'); return r; } catch (e: any) {
        await c.query('rollback to s'); if (!String(e.code).startsWith('SW')) throw e; return null; }
    };
    const entries = (u: string[], from: string, to: string) => q(`select id, user_id from app.roster_entries where is_active and user_id = any($1) and lower(period) between now() + $2::interval and now() + $3::interval
      order by lower(period), user_id`, [u, from, to]);
    const publish = async (from: string, to: string, kind: string) => {
      for (const e of await entries(rns, from, to)) {
        if (used.has(e.user_id)) continue;
        await as(e.user_id);
        const r = await attempt(() => q('select app.publish_listing($1,$2,$3,null,$4) r', [e.id, kind, reasons[key % 5], k()]));
        if (r) { used.add(e.user_id); return { id: r[0].r.id as string, poster: e.user_id as string }; }
      }
      throw new Error('seed: หาเวรลงประกาศไม่ได้');
    };
    const accept = async (l: { id: string; poster: string }, kind: string) => {
      for (const u of rns) {
        if (u === l.poster || used.has(u)) continue;
        await as(u);
        const offers = kind === 'swap' ? (await q('select entry_id, mine, theirs from app.swap_options($1)', [l.id])).map((x) => x.entry_id) : [null];
        for (const o of offers) if (await attempt(() => q('select app.accept_listing($1,$2,$3)', [l.id, o, k()]))) { used.add(u); return u; }
      }
      return null;
    };
    const upto = async (step: string, from: string, to: string, kind: string) => {
      for (let i = 0; i < 6; i++) {
        const l = await publish(from, to, kind);
        if (step === 'open') return l;
        const taker = await accept(l, kind);
        if (!taker) { used.delete(l.poster); await as(l.poster); await q('select app.withdraw_listing($1)', [l.id]); used.add(l.poster); continue; }
        if (step === 'matched') return { ...l, taker };
        await as(l.poster); await q('select app.sign_listing($1)', [l.id]);
        if (step === 'pending') return { ...l, taker };
        await as(head);
        await q('select app.decide_listing($1,$2,$3)', [l.id, step !== 'rejected', step === 'rejected' ? 'ผลัดนี้มีน้องใหม่สองคนแล้ว' : 'หาคนอื่นแทนไม่ได้ และตรวจเวลาพักแล้ว']);
        if (step === 'cancel_requested') { await as(l.poster); await q('select app.request_cancel($1,$2)', [l.id, 'ธุระเลื่อนไปแล้ว']); }
        return { ...l, taker };
      }
      throw new Error('seed: จับคู่ไม่ได้ ' + step);
    };
    await c.query('begin');
    await upto('pending', '4 days', '9 days', 'swap');
    await upto('matched', '5 days', '12 days', 'cover');
    await upto('approved', '4 days', '12 days', 'swap');
    used.clear();
    await upto('pending', '10 hours', '60 hours', 'cover');
    await upto('cancel_requested', '8 days', '16 days', 'cover');
    await upto('rejected', '9 days', '16 days', 'cover');
    used.clear();
    await upto('open', '12 hours', '48 hours', 'cover');
    await upto('open', '4 days', '8 days', 'swap');
    await upto('open', '5 days', '10 days', 'cover');
    await upto('open', '9 days', '15 days', 'swap');
    await upto('open', '12 days', '20 days', 'cover');
    await as(null);
    const [old] = await entriesPast();
    await q(`insert into app.listings (ward_id, poster_id, roster_entry_id, kind, reason, status, starts_at) select ward_id, user_id, id, 'cover', 'personal', 'expired', lower(period) from app.roster_entries where id = $1`, [old.id]);
    // วันลา: สองรายการไม่ชนเวร หนึ่งรายการชนเวร
    await as(head);
    const off = await q(`select u.id, d::date::text d from app.users u, generate_series(app.today() + 6, app.today() + 14, interval '1 day') d
      where u.id = any($1) and not exists (select 1 from app.roster_entries r where r.user_id = u.id and r.is_active and r.duty_date = d::date) order by d, u.id limit 2`, [rns]);
    for (const x of off) await q(`select app.add_leave($1,'vacation',$2,$2)`, [x.id, x.d]);
    const [hit] = await entries(rns, '16 days', '20 days');
    await q(`select app.add_leave($1,'training',(select duty_date from app.roster_entries where id=$2),(select duty_date from app.roster_entries where id=$2))`, [hit.user_id, hit.id]);
    await q(`update app.notifications set push_status = 'skipped'`);
    await c.query('commit');
    return true;

    function entriesPast() { return q(`select id from app.roster_entries where is_active and duty_date = app.today() - 3 order by user_id limit 1`); }
  } finally { await c.end(); }
}
