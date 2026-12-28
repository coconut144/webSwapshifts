// ทดสอบกฎและสถานะกับ Postgres จริง: npm test
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { Pool } from 'pg';
import { ensureDatabase, localUrl, startLocalDb } from '../scripts/localdb.ts';
import { migrate } from '../scripts/migrate.ts';
import { seed } from '../scripts/seed.ts';
import { activateHead, createWard } from '../scripts/setup.ts';

let pool: Pool, stop: (() => Promise<void>) | null;
let ward: string, icu: string, head: string, hosp: string;
const tpl: Record<string, string> = {};
const uuid = () => crypto.randomUUID();

// วันที่ในไฟล์งานคือ ธ.ค. 2569 – เม.ย. 2570 เมื่อเวลาจริงผ่านไปแล้วเลื่อนทั้งชุดไปปีถัดไป พร้อมวันบังคับใช้ของเกณฑ์ประเทศ
const bkk = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bangkok' }).format(new Date());
const Y0 = Number(bkk.slice(0, 4)) + (bkk.slice(5) >= '12-24' ? 1 : 0), Y1 = Y0 + 1;

before(async () => {
  stop = await startLocalDb();
  await ensureDatabase('shift_test', true);
  const log = console.log; console.log = () => {};
  await migrate(localUrl('shift_test')); console.log = log;
  await seed(localUrl('shift_test'));
  pool = new Pool({ connectionString: localUrl('shift_test'), max: 60 });
  await own(`update app.national_policies set effective_from = $1 where severity = 'block'`, [`${Y1}-03-16`]);
  ward = (await own(`select id from app.wards where code='MEDM'`))[0].id;
  icu = (await own(`select id from app.wards where code='ICU'`))[0].id;
  hosp = (await own(`select id from app.hospitals`))[0].id;
  head = (await own(`select user_id from app.user_roles where ward_id=$1 and role='ward_head'`, [ward]))[0].user_id;
  for (const t of await own(`select id, code from app.shift_templates where ward_id=$1`, [ward])) tpl[t.code] = t.id;
});
after(async () => { await pool?.end(); await stop?.(); });

const own = async (sql: string, v: unknown[] = []) => (await pool.query(sql, v)).rows;
/** รันแบบเดียวกับเว็บ: บทบาท app_user + ตัวตนผู้ใช้ */
async function as(user: string, sql: string, v: unknown[] = []) {
  const c = await pool.connect();
  try {
    await c.query('begin'); await c.query('set local role app_user');
    await c.query(`select set_config('app.user_id', $1, true)`, [user]);
    const r = await c.query(sql, v); await c.query('commit'); return r.rows;
  } catch (e) { await c.query('rollback'); throw e; } finally { c.release(); }
}
const call = async (user: string, fn: string, ...args: unknown[]) =>
  (await as(user, `select app.${fn}(${args.map((_, i) => `$${i + 1}`).join(',')}) r`, args))[0].r;
const code = (n: number, re?: RegExp) => (e: any) => { assert.equal(e.code, `SW${n}`, e.message); if (re) assert.match(e.message, re); return true; };

/** คนใหม่ไม่มีเวร จึงคุมสถานการณ์ได้ */
async function nurse(f: Record<string, unknown> = {}, w = ward) {
  const cols = { hospital_id: hosp, ward_id: w, employee_no: 'T' + uuid().slice(0, 8), full_name: 'ทดสอบ', nickname: 'ทดสอบ', status: 'active', ...f };
  return (await own(`insert into app.users (${Object.keys(cols)}) values (${Object.keys(cols).map((_, i) => `$${i + 1}`)}) returning id`, Object.values(cols)))[0].id as string;
}
/** วันที่ห่างจากวันนี้ n วัน */
const day = async (n: number) => (await own(`select (app.today() + $1::int)::text d`, [n]))[0].d as string;
async function shift(user: string, n: number, codeName = 'ช', incharge = false, w = ward) {
  return (await own(`insert into app.roster_entries (ward_id,user_id,duty_date,shift_template_id,period,is_incharge,source)
    select $1,$2,app.today()+$3::int,t.id,app._shift_period(t,app.today()+$3::int,'same_day'),$5,'master' from app.shift_templates t where t.ward_id=$1 and t.code=$4 returning id`,
    [w, user, n, codeName, incharge]))[0].id as string;
}
const publish = async (u: string, e: string, kind = 'cover', wanted: string[] | null = null) => (await call(u, 'publish_listing', e, kind, 'personal', wanted, uuid())).id as string;
const accept = (u: string, l: string, offered: string | null = null, key = uuid()) => call(u, 'accept_listing', l, offered, key);
const status = async (l: string) => (await own('select status from app.listings where id=$1', [l]))[0].status;
async function pending(n = 40) {
  const a = await nurse(), b = await nurse(), e = await shift(a, n), l = await publish(a, e);
  await accept(b, l); await call(a, 'sign_listing', l);
  return { a, b, e, l };
}

test('T01 กดรับพร้อมกัน 50 คน สำเร็จคนเดียว', async () => {
  const a = await nurse(), e = await shift(a, 30), l = await publish(a, e);
  const takers = await Promise.all(Array.from({ length: 50 }, () => nurse()));
  const r = await Promise.allSettled(takers.map((t) => accept(t, l)));
  assert.equal(r.filter((x) => x.status === 'fulfilled').length, 1);
  for (const x of r) if (x.status === 'rejected') assert.equal(x.reason.code, 'SW409', x.reason.message);
  assert.equal((await own('select count(*)::int n from app.shift_holds where listing_id=$1', [l]))[0].n, 1);
});

test('T02 ส่งรับซ้ำด้วยคีย์เดิม ได้ผลเดิม', async () => {
  const a = await nurse(), b = await nurse(), l = await publish(a, await shift(a, 30)), key = uuid();
  const r = await Promise.all([accept(b, l, null, key), accept(b, l, null, key), accept(b, l, null, key)]);
  assert.deepEqual(r[0], r[1]); assert.deepEqual(r[1], r[2]);
  assert.equal((await own(`select count(*)::int n from app.approval_logs where listing_id=$1 and event='accept'`, [l]))[0].n, 1);
});

test('T03 เวรดึก 1 ม.ค. ตกเดือนถูกต้องทั้งสองวิธีนับวัน', async () => {
  const r = await own(`select rule, d::text, lower(p) at time zone 'Asia/Bangkok' = timestamp '2027-01-01 00:00' ok from (
    select 'same_day' rule, date '2027-01-01' d, app._shift_period(t,'2027-01-01','same_day') p from app.shift_templates t where id=$1
    union all select 'previous_day', date '2026-12-31', app._shift_period(t,'2026-12-31','previous_day') from app.shift_templates t where id=$1) x`, [tpl['ด']]);
  assert.deepEqual(r.map((x) => x.ok), [true, true]);
});

test('T05 คนต่างหอไม่เห็นประกาศและรับไม่ได้', async () => {
  const i = await nurse({}, icu), l = await publish(i, await shift(i, 20, 'ช', false, icu));
  const m = await nurse();
  assert.equal((await as(m, 'select 1 from app.listings where id=$1', [l])).length, 0);
  await assert.rejects(accept(m, l), code(404));
  const noComp = await nurse({}, icu);
  await assert.rejects(accept(noComp, l), code(422, /competency/));
});

test('T06 ปฐมนิเทศรับเวรหัวหน้าเวรไม่ได้ และตำแหน่งต้องตรงกัน', async () => {
  const a = await nurse({ can_be_incharge: true }), l = await publish(a, await shift(a, 30, 'ช', true));
  await assert.rejects(accept(await nurse({ is_orientation: true, can_be_incharge: true }), l), code(422, /คุณสมบัติ/));
  await assert.rejects(accept(await nurse(), l), code(422, /คุณสมบัติ/));
  const l2 = await publish(a, await shift(a, 33));
  await assert.rejects(accept(await nurse({ position: 'NA' }), l2), code(422, /ตำแหน่ง/));
});

test('E03 รับสองประกาศเวลาชนกันระหว่างรออนุมัติไม่ได้', async () => {
  const a = await nurse(), b = await nurse(), c = await nurse();
  const l1 = await publish(a, await shift(a, 30)), l2 = await publish(b, await shift(b, 30));
  const r = await Promise.allSettled([accept(c, l1), accept(c, l2)]);
  assert.equal(r.filter((x) => x.status === 'fulfilled').length, 1);
});

test('T07 แลกเวรครบเส้นทาง ตารางสลับ เอกสารมีเลข แจ้งเตือนครบ', async () => {
  const a = await nurse(), b = await nurse(), ea = await shift(a, 30, 'ช'), eb = await shift(b, 32, 'บ');
  const l = await publish(a, ea, 'swap', [await day(32)]);
  await accept(b, l, eb); await call(a, 'sign_listing', l);
  assert.equal((await call(head, 'decide_listing', l, true, null)).status, 'approved');
  const r = await own(`select user_id, duty_date::text d from app.roster_entries where listing_id=$1 and is_active`, [l]);
  assert.deepEqual(new Set(r.map((x) => x.user_id + x.d)), new Set([b + (await day(30)), a + (await day(32))]));
  const [doc] = await as(a, 'select doc_no, snapshot from app.documents where listing_id=$1', [l]);
  assert.match(doc.doc_no, /^DEMO-MEDM-25\d\d-\d{4}$/);
  assert.equal(doc.snapshot.return_shift.code, 'บ');
  for (const u of [a, b, head]) assert.ok((await as(u, `select 1 from app.notifications where url=$1`, ['/listing/' + l])).length >= 1);
  assert.equal((await own('select count(*)::int n from app.entry_claims where listing_id=$1', [l]))[0].n, 0);
});

test('แลกเวรได้เฉพาะวันที่ผู้ประกาศเปิดรับ', async () => {
  const a = await nurse(), b = await nurse(), l = await publish(a, await shift(a, 30), 'swap', [await day(33)]);
  await assert.rejects(accept(b, l, await shift(b, 35)), code(422, /ไม่ได้เปิดรับ/));
});

test('T08 ยกเลิกหลังอนุมัติต้องผ่านหัวหน้าหอ ตารางย้อนกลับ เอกสาร VOID', async () => {
  const { a, b, l } = await pending(41);
  await call(head, 'decide_listing', l, true, null);
  await assert.rejects(call(a, 'withdraw_listing', l), code(409, /ผ่านหัวหน้าหอ/));
  await assert.rejects(call(a, 'decide_cancel', l, true, 'x'), code(403));
  await call(b, 'request_cancel', l, 'ติดธุระ');
  await call(head, 'decide_cancel', l, true, null);
  assert.equal(await status(l), 'cancelled');
  const r = await own('select user_id from app.roster_entries where duty_date=app.today()+41 and is_active and user_id = any($1)', [[a, b]]);
  assert.deepEqual(r.map((x) => x.user_id), [a]);
  assert.equal((await own('select status from app.documents where listing_id=$1', [l]))[0].status, 'void');
});

test('E04 ถอนตัวระหว่างรออนุมัติ: ผู้รับถอนแล้วเปิดใหม่ ผู้ประกาศถอนแล้วยกเลิก', async () => {
  const x = await pending(42);
  await call(x.b, 'withdraw_listing', x.l); assert.equal(await status(x.l), 'open');
  const c = await nurse(); await accept(c, x.l);
  await call(x.a, 'withdraw_listing', x.l); assert.equal(await status(x.l), 'cancelled');
  assert.equal((await own('select count(*)::int n from app.shift_holds where listing_id=$1', [x.l]))[0].n, 0);
  await publish(x.a, x.e); // ปล่อยเวรเดิมแล้วจึงประกาศใหม่ได้
});

test('หัวหน้าหออนุมัติของตัวเองไม่ได้ และคนอื่นอนุมัติไม่ได้', async () => {
  const { a, b, l } = await pending(43);
  await assert.rejects(call(a, 'decide_listing', l, true, null), code(403));
  await assert.rejects(call(b, 'decide_listing', l, true, null), code(403));
  const l2 = await publish(a, await shift(a, 45));
  await assert.rejects(accept(head, l2), code(422, /ผู้อนุมัติ/)); // B-02
  await own('update app.wards set allow_head_take=true where id=$1', [ward]);
  await assert.rejects(accept(head, l2), code(422, /รักษาการ/));
  const acting = await nurse(); await own(`insert into app.user_roles (user_id, ward_id, role, valid_to) values ($1,$2,'ward_head',app.today()+7)`, [acting, ward]);
  await accept(head, l2); await call(a, 'sign_listing', l2);
  assert.equal((await own(`select count(*)::int n from app.notifications where user_id=$1 and url=$2 and title like 'รออนุมัติ%'`, [head, '/listing/' + l2]))[0].n, 0);
  assert.equal((await own(`select count(*)::int n from app.notifications where user_id=$1 and url=$2 and title like 'รออนุมัติ%'`, [acting, '/listing/' + l2]))[0].n, 1);
  await assert.rejects(call(head, 'decide_listing', l2, true, null), code(403, /ตัวเอง/));
  await call(acting, 'decide_listing', l2, true, null); assert.equal(await status(l2), 'approved');
  await own('update app.wards set allow_head_take=false where id=$1', [ward]); await own('delete from app.user_roles where user_id=$1', [acting]);
  await assert.rejects(call(head, 'decide_listing', l, false, ' '), code(422, /เหตุผล/));
});

test('ตรวจกฎซ้ำตอนอนุมัติ: ผู้รับลาหลังกดรับ', async () => {
  const { b, l } = await pending(44);
  await call(head, 'add_leave', b, 'personal', await day(44), await day(44));
  await assert.rejects(call(head, 'decide_listing', l, true, null), code(422, /วันลา/));
});

test('ฉุกเฉิน: หัวหน้าเวรรับรอง ตารางเปลี่ยนทันที หัวหน้าหออนุมัติย้อนหลัง', async () => {
  const a = await nurse(), b = await nurse(), ic = await nurse({ can_be_incharge: true });
  const e = await shift(a, 1, 'D12'), l = await publish(a, e);
  await shift(ic, 1, 'D12', true);
  await accept(b, l); await call(a, 'sign_listing', l);
  await assert.rejects(call(b, 'provisional_approve', l), code(403));
  await call(ic, 'provisional_approve', l);
  assert.equal((await own('select user_id from app.roster_entries where listing_id=$1 and is_active', [l]))[0].user_id, b);
  assert.equal((await own('select count(*)::int n from app.documents where listing_id=$1', [l]))[0].n, 0);
  await call(head, 'decide_listing', l, true, null);
  assert.ok((await own('select snapshot from app.documents where listing_id=$1', [l]))[0].snapshot.incharge);
});

test('ฉุกเฉิน: ไม่อนุมัติย้อนหลังก่อนเริ่มเวร ตารางกลับเป็นเดิม', async () => {
  const a = await nurse(), b = await nurse(), ic = await nurse({ can_be_incharge: true });
  const l = await publish(a, await shift(a, 2, 'D12')); await shift(ic, 2, 'D12', true);
  await accept(b, l); await call(a, 'sign_listing', l); await call(ic, 'provisional_approve', l);
  await call(head, 'decide_listing', l, false, 'คนไม่พอ');
  assert.equal(await status(l), 'reversed');
  assert.equal((await own('select user_id from app.roster_entries where duty_date=app.today()+2 and is_active and user_id=any($1)', [[a, b]]))[0].user_id, a);
});

test('หมดเวลาลงนามแล้วเปิดใหม่ เวรเริ่มแล้วหมดอายุ', async () => {
  const a = await nurse(), b = await nurse(), l = await publish(a, await shift(a, 46)); await accept(b, l);
  await own(`update app.listings set sign_deadline = now() - interval '1 minute' where id=$1`, [l]);
  const { l: l2 } = await pending(47);
  await own(`update app.listings set starts_at = now() - interval '1 minute' where id=$1`, [l2]);
  await own('select app.run_due()');
  assert.equal(await status(l), 'open'); assert.equal(await status(l2), 'expired');
});

test('E08 แก้ตารางต้นทาง ประกาศถูกปิด', async () => {
  const { a, l } = await pending(48);
  await call(head, 'edit_roster', a, await day(48), '[]', null);
  assert.equal(await status(l), 'cancelled');
});

test('E10 ผู้รับพ้นสภาพ ประกาศเปิดใหม่', async () => {
  const { b, l } = await pending(49);
  await call(head, 'save_member', ward, b, JSON.stringify({ status: 'left' }));
  assert.equal(await status(l), 'open');
  assert.equal((await as(b, 'select 1 from app.listings')).length, 0);
});

test('T09 แยกข้อมูลระหว่างหอทุกตาราง และ app_user เขียนตารางตรงไม่ได้', async () => {
  const i = await nurse({}, icu);
  for (const t of ['listings', 'roster_entries', 'users', 'wards', 'pay_rates', 'shift_templates', 'roster_months', 'user_roles'])
    assert.equal((await as(i, `select 1 from app.${t} where ${t === 'wards' ? 'id' : 'ward_id'}=$1 limit 1`, [ward])).length, 0, t);
  for (const t of ['ward_invites', 'documents', 'leave_records', 'approval_logs', 'audit_log', 'roster_amendments'])
    assert.equal((await as(i, `select 1 from app.${t} limit 1`)).length, 0, t);
  for (const t of ['user_credentials', 'sessions', 'push_subscriptions', 'idempotency_keys'])
    await assert.rejects(as(i, `select 1 from app.${t}`), /permission denied/, t);
  await assert.rejects(as(head, `update app.roster_entries set user_id = user_id`), /permission denied/);
  await assert.rejects(as(head, `select app._release(gen_random_uuid())`), /permission denied/);
  await assert.rejects(as(head, `select app.run_due()`), /permission denied/);
  assert.equal((await as('00000000-0000-0000-0000-000000000000', 'select 1 from app.users')).length, 0);
  await assert.rejects(call(i, 'lock_month', ward, '2026-01-01', true), code(403));
  await assert.rejects(as(i, 'select * from app.ward_pay_lines($1, $2)', [ward, '2026-01-01']), code(403));
});

test('วันลาของเพื่อนเป็นข้อมูลส่วนตัว', async () => {
  const a = await nurse(), b = await nurse();
  await call(head, 'add_leave', a, 'sick', await day(50), await day(51));
  assert.equal((await as(a, 'select 1 from app.leave_records')).length, 1);
  assert.equal((await as(b, 'select 1 from app.leave_records')).length, 0);
});

test('T12 audit log มีค่าเดิม ค่าใหม่ ผู้ทำ และแก้ไม่ได้แม้เป็นเจ้าของฐานข้อมูล', async () => {
  const a = await nurse(), e = await shift(a, 52);
  await call(head, 'edit_roster', a, await day(52), '[]', null);
  const [r] = await own(`select * from app.audit_log where row_id=$1 and action='UPDATE'`, [e]);
  assert.equal(r.old_data.is_active, true); assert.equal(r.new_data.is_active, false); assert.equal(r.actor_id, head);
  await assert.rejects(own('update app.audit_log set action=action'), code(403));
  await assert.rejects(own('delete from app.audit_log'), code(403));
  await assert.rejects(own('truncate app.audit_log'), code(403));
});

test('ล็อกเดือน: ต้องยืนยันเวรที่เหลือ สรุปเบิกนับเฉพาะเวรที่ขึ้นจริง แก้ต่อได้ด้วยใบแก้ไข', async () => {
  const [{ m }] = await own(`select (app.month_of(app.today()) - interval '1 month')::date::text m`);
  const [{ cur }] = await own(`select app.month_of(app.today())::text cur`);
  await assert.rejects(call(head, 'lock_month', ward, cur, true), code(422, /เวรสุดท้าย/));
  await assert.rejects(call(head, 'lock_month', ward, m, false), code(422, /ไม่ได้ยืนยัน/));
  await call(head, 'lock_month', ward, m, true);
  const lines = await as(head, 'select duty_status, count(*)::int n from app.ward_pay_lines($1,$2) group by 1', [ward, m]);
  assert.deepEqual(new Set(lines.map((x) => x.duty_status)), new Set(['worked', 'absent']));
  const [x] = await own(`select user_id, duty_date::text d from app.roster_entries where ward_id=$1 and duty_date between $2::date and $2::date+20 and is_active limit 1`, [ward, m]);
  await assert.rejects(call(head, 'edit_roster', x.user_id, x.d, '[]', null), code(422, /ใบแก้ไข/));
  assert.match((await call(head, 'edit_roster', x.user_id, x.d, '[]', 'พบว่าลงผิดคน')).amendment, /^AM-/);
  await assert.rejects(call(head, 'import_roster', ward, m, '[]'), code(422, /ล็อกแล้ว/));
});

test('ผู้รักษาการมีวันหมดอายุ และแต่งตั้งต่อไม่ได้', async () => {
  const a = await nurse(), b = await nurse();
  await assert.rejects(call(head, 'grant_role', a, 'ward_head', null, null), code(422, /วันสิ้นสุด/));
  await call(head, 'grant_role', a, 'ward_head', null, await day(7));
  await assert.rejects(call(a, 'grant_role', b, 'ward_head', null, await day(7)), code(403));
  const { l } = await pending(53);
  assert.equal((await call(a, 'decide_listing', l, true, null)).status, 'approved');
  await own(`update app.user_roles set valid_from=app.today()-9, valid_to=app.today()-1 where user_id=$1`, [a]);
  const { l: l2 } = await pending(54);
  await assert.rejects(call(a, 'decide_listing', l2, true, null), code(403));
});

test('ประกาศซ้ำเวรเดิมไม่ได้ และประกาศเวรคนอื่นไม่ได้', async () => {
  const a = await nurse(), b = await nurse(), e = await shift(a, 55);
  const r = await Promise.allSettled([publish(a, e), publish(a, e)]);
  assert.equal(r.filter((x) => x.status === 'fulfilled').length, 1);
  await assert.rejects(publish(b, e), code(404));
});

test('ผลตรวจกฎของคู่แลก คนที่ไม่เกี่ยวข้องไม่เห็น', async () => {
  const { a, b, l } = await pending(56);
  await own(`update app.users set employment_type='temporary' where id=$1`, [b]);
  assert.equal((await call(a, 'rules_for_listing', l)).taker.length, 0); // ยอดเบิกเป็นเรื่องของผู้อนุมัติ (B-11)
  assert.equal((await call(head, 'rules_for_listing', l)).taker[0].level, 'info');
  assert.ok((await call(head, 'rules_for_listing', l)).taker.length > 0);
  assert.equal((await call(await nurse(), 'rules_for_listing', l)).taker.length, 0);
});

test('ตั้งหอใหม่จากศูนย์ และหัวหน้าหอรีเซ็ตบัญชีสมาชิก', async () => {
  const c = await pool.connect();
  try {
    assert.match(await createWard(c as any, { 'hospital-code': 'H9', hospital: 'รพ.ใหม่', 'ward-code': 'M1', ward: 'หอใหม่', 'head-no': '9001', head: 'หัวหน้า ใหม่' }), /^[0-9A-F]{8}$/);
    assert.equal(await activateHead(c as any, '9001'), 0); // ยังไม่สมัคร เปิดใช้ไม่ได้
    await c.query(`update app.users set status='pending' where employee_no='9001'`);
    assert.equal(await activateHead(c as any, '9001'), 1);
  } finally { c.release(); }
  const a = await nurse();
  await own(`insert into app.user_credentials (user_id, password_hash, pin_hash) values ($1,'x','x')`, [a]);
  await assert.rejects(call(await nurse(), 'reset_account', a), code(403));
  await assert.rejects(call(head, 'reset_account', head), code(422));
  await call(head, 'reset_account', a);
  assert.equal((await own('select 1 from app.user_credentials where user_id=$1', [a])).length, 0);
});

test('รายละเอียดเหตุผล: เห็นเฉพาะคู่ของรายการและหัวหน้าหอ ไม่อยู่ในเอกสาร แก้ภายหลังไม่ได้', async () => {
  const a = await nurse(), b = await nurse(), other = await nurse(), l = await publish(a, await shift(a, 81));
  const sees = async (u: string) => (await as(u, 'select detail from app.listing_notes where listing_id=$1', [l]))[0]?.detail;
  await assert.rejects(call(other, 'add_reason_detail', l, 'x'), code(403));
  await call(a, 'add_reason_detail', l, ' งานรับปริญญา '); await call(a, 'add_reason_detail', l, 'ข้อความอื่น');
  assert.deepEqual([await sees(a), await sees(head), await sees(b), await sees(other)], ['งานรับปริญญา', 'งานรับปริญญา', undefined, undefined]);
  await accept(b, l); assert.equal(await sees(b), 'งานรับปริญญา');
  await call(a, 'sign_listing', l); await call(head, 'decide_listing', l, true, null);
  assert.doesNotMatch((await own('select snapshot::text s from app.documents where listing_id=$1', [l]))[0].s, /ปริญญา/);
});

// ---------------------------------------------------------------- รายการปรับปรุง 20 ธ.ค. 2569
test('B-03 ทุกระดับของกฎ: ต้องมีเหตุผลก่อนอนุมัติ ประเภทการจ้างเป็นแค่ข้อมูล', async () => {
  const a = await nurse(), b = await nurse({ employment_type: 'temporary' }), l = await publish(a, await shift(a, 61, 'ช'));
  await shift(b, 60, 'บ'); // ลงเที่ยงคืนแล้วขึ้นเช้า
  await accept(b, l); await call(a, 'sign_listing', l);
  const r = (await call(head, 'rules_for_listing', l)).taker as any[];
  assert.deepEqual(r.map((x) => [x.code, x.level]), [['R12', 'info'], ['N-03', 'warn'], ['W-02', 'override']]);
  await assert.rejects(call(head, 'decide_listing', l, true, null), code(422, /เหตุผล/));
  await assert.rejects(call(head, 'decide_listing', l, true, 'สั้นไป'), code(422, /10 ตัวอักษร/));
  await call(head, 'decide_listing', l, true, 'หาคนอื่นไม่ได้แล้วจริง ๆ');
  const [g] = await own(`select event, reason, actor_id, snapshot::text s from app.approval_logs where listing_id=$1 order by id desc limit 1`, [l]);
  assert.deepEqual([g.event, g.reason, g.actor_id], ['approve_override', 'หาคนอื่นไม่ได้แล้วจริง ๆ', head]); assert.match(g.s, /W-02/);
});

test('B-03 ปฐมนิเทศ: ไม่มีพี่เลี้ยงในผลัดรับไม่ได้ มีพี่เลี้ยงรับได้พร้อมคำเตือน', async () => {
  const a = await nurse(), o = await nurse({ is_orientation: true }), l = await publish(a, await shift(a, 94));
  await assert.rejects(accept(o, l), code(422, /ไม่มีพี่เลี้ยง/));
  await shift(await nurse({ is_senior: true, nickname: 'พี่เลี้ยง' }), 94);
  assert.match((await call(o, 'rules_for_me', l))[0].message, /พี่เลี้ยง/);
  assert.equal((await accept(o, l)).status, 'matched');
});

test('B-14 ปฐมนิเทศรับเวรดึกจากคนอื่นเกินเพดานต่อสัปดาห์ต้องให้หัวหน้าพิจารณา และหัวหน้าเห็นภาระสะสม', async () => {
  const [{ mon }] = await own(`select (date_trunc('week', app.today() + 40)::date - app.today())::int mon`);
  const o = await nurse({ is_orientation: true }), sr = await nurse({ is_senior: true }), ls: string[] = [];
  for (const d of [1, 3, 5]) { await shift(sr, mon + d, 'ด'); const a = await nurse(); ls.push(await publish(a, await shift(a, mon + d, 'ด'))); if (d === 3) { await accept(o, ls[1]); await call(a, 'sign_listing', ls[1]); } else if (d === 1) await accept(o, ls[0]); }
  assert.ok((await call(o, 'rules_for_me', ls[2])).some((x: any) => x.code === 'W-12' && x.level === 'override' && /ครั้งที่ 3/.test(x.message)));
  await accept(o, ls[2]); // ระดับ "ต้องมีเหตุผล" รับได้ ไปตัดสินที่หัวหน้า
  const load = await call(head, 'taker_load', ls[1]);
  assert.deepEqual([load.nights, load.hours, load.doubles, load.moved], [3, 24, 0, 3]);
  assert.equal(await call(o, 'taker_load', ls[1]), null);
});

test('B-04 B-05 B-13 แจ้งครั้งเดียว เฉพาะคนที่รับได้ และเงียบเมื่อมีคนรับแล้ว', async () => {
  const a = await nurse({ nickname: 'ผู้ขาย' }), ok = await nurse(), busy = await nurse(), mute = await nurse(), urgent = await nurse(), fin = await nurse({ takes_shifts: false });
  await call(mute, 'set_notify_scope', 'off'); await call(urgent, 'set_notify_scope', 'urgent');
  await shift(busy, 96); const l = await publish(a, await shift(a, 96));
  const got = async (u: string) => own(`select title, read_at from app.notifications where user_id=$1 and listing_id=$2 and event='publish'`, [u, l]);
  assert.equal((await got(ok)).length, 1); assert.match((await got(ok))[0].title, /^ผู้ขาย หาคนอยู่แทน/);
  for (const u of [busy, mute, urgent, fin, head]) assert.equal((await got(u)).length, 0);
  await assert.rejects(own(`insert into app.notifications (user_id,title,url,event) values ($1,'x',$2,'publish')`, [ok, '/listing/' + l]), (e: any) => e.code === '23505');
  await own(`select app._notify($1,'ซ้ำ','',$2), app._notify($1,'ซ้ำ','',$2)`, [ok, '/listing/' + l]);
  assert.equal((await own(`select count(*)::int n from app.notifications where user_id=$1 and title='ซ้ำ'`, [ok]))[0].n, 1);
  const w = await nurse(); await accept(w, l); assert.ok((await got(ok))[0].read_at);
});

test('B-04 ขอแลกเวรแจ้งเฉพาะคนที่มีเวรแลกได้', async () => {
  const a = await nurse(), yes = await nurse(), no = await nurse(), e = await shift(a, 98); await shift(yes, 99);
  const l = await publish(a, e, 'swap', [await day(99)]);
  const n = async (u: string) => (await own(`select count(*)::int n from app.notifications where user_id=$1 and listing_id=$2`, [u, l]))[0].n;
  assert.deepEqual([await n(yes), await n(no)], [1, 0]);
});

test('B-06 ยืนยันทั้งเดือน: ข้ามคนไม่มาและคนลา ยอดเบิกไม่เป็นศูนย์', async () => {
  const [{ m, d }] = await own(`select app.month_of(app.today())::text m, (app.month_of(app.today()) - app.today())::int d`);
  const a = await nurse(), b = await nurse(), c = await nurse();
  const past = async (u: string) => { const e = await shift(u, d, 'บ'); await own(`update app.roster_entries set period=tstzrange(now()-interval '9 hours', now()-interval '1 hour') where id=$1`, [e]); return e; };
  await past(a); const eb = await past(b); await past(c);
  await call(head, 'mark_attendance', eb, 'absent');
  await own(`insert into app.leave_records (ward_id,user_id,leave_type,starts_on,ends_on) values ($1,$2,'sick',app.today()-1,app.today())`, [ward, c]);
  await assert.rejects(call(a, 'confirm_shifts', ward, m, null), code(403));
  const r = await call(head, 'confirm_shifts', ward, m, null); assert.ok(r.confirmed > 0 && r.on_leave >= 1);
  const lines = await as(head, 'select user_id, duty_status, rate from app.ward_pay_lines($1,$2) where user_id = any($3)', [ward, m, [a, b, c]]);
  const st = Object.fromEntries(lines.map((x) => [x.user_id, x.duty_status]));
  assert.deepEqual([st[a], st[b], st[c]], ['worked', 'absent', 'scheduled']);
  assert.equal(Number(lines.find((x) => x.user_id === a)!.rate), 300);
});

test('B-07 B-16 คนที่ไม่ขึ้นเวรรับเวรไม่ได้ และวันลาที่ลบยังอยู่ในระบบ', async () => {
  const a = await nurse(), f = await nurse(), l = await publish(a, await shift(a, 97));
  await call(head, 'set_takes_shifts', f, false); await assert.rejects(accept(f, l), code(422, /ไม่ได้ขึ้นเวร/));
  await assert.rejects(call(head, 'set_takes_shifts', a, false), code(422, /เวรข้างหน้า/));
  const b = await nurse(), lv = (await call(head, 'add_leave', b, 'sick', await day(97), await day(97))).id;
  await assert.rejects(accept(b, l), code(422, /วันลา/));
  await call(head, 'delete_leave', lv);
  assert.equal((await as(head, 'select 1 from app.leave_records where id=$1', [lv])).length, 0);
  assert.equal((await own('select deleted_by from app.leave_records where id=$1', [lv]))[0].deleted_by, head);
  assert.equal((await accept(b, l)).status, 'matched');
});

test('B-21 ส่วนเพิ่มวันหยุดและ OT คิดเมื่อตั้งไว้เท่านั้น', async () => {
  const a = await nurse(), [{ m, off }] = await own(`select (app.month_of(app.today()) + interval '4 months')::date::text m, ((app.month_of(app.today()) + interval '4 months')::date - app.today())::int off`);
  for (const n of [1, 3, 5]) await shift(a, off + n);
  const lines = () => as(head, 'select is_holiday, holiday_rate::float h, is_ot, ot_rate::float o from app.ward_pay_lines($1,$2) where user_id=$3 order by duty_date', [ward, m, a]);
  assert.ok((await lines()).every((x) => !x.is_ot && x.h === null));
  await own('insert into app.holidays values ($1, ($2::date + 3), $3) on conflict do nothing', [hosp, m, 'ทดสอบ']);
  await call(head, 'save_rates', ward, m, JSON.stringify([{ employment_type: 'civil_servant', pay_category: 'holiday', amount: 100 }, { employment_type: 'civil_servant', pay_category: 'ot', amount: 500 }]));
  await own('update app.wards set ot_after_shifts=2 where id=$1', [ward]);
  const r = await lines(); assert.equal(r[1].h, 100); assert.deepEqual(r.map((x) => [x.is_ot, x.o]), [[false, null], [false, null], [true, 500]]);
  await own('update app.wards set ot_after_shifts=null where id=$1', [ward]);
});

// ---------------------------------------------------------------- กฎลำดับเวร T01–T20 (task-shift-sequence-rules.md ข้อ 5)
const RANK: Record<string, number> = { ok: -1, info: 0, warn: 1, override: 2, block: 3 };
/** เวรในวันที่ระบุ วิธีเขียนเวรดึกตามหอ หรือระบุเอง */
async function at(user: string, d: string, c: string, rule?: string) {
  return (await own(`insert into app.roster_entries (ward_id,user_id,duty_date,shift_template_id,period,source)
    select $1,$2,$3::date,t.id,app._shift_period(t,$3::date,coalesce($5,w.night_rule)),'master' from app.shift_templates t join app.wards w on w.id=t.ward_id where t.ward_id=$1 and t.code=$4 returning id`, [ward, user, d, c, rule ?? null]))[0].id as string;
}
/** ผู้รับมีเวร before แล้วดูกระดานของเวร c วันที่ d */
async function board(before: [string, string][], d: string, c: string, f: Record<string, unknown> = {}, rule?: string) {
  const b = await nurse(f), a = await nurse();
  for (const [x, y] of before) await at(b, x, y);
  const l = await publish(a, await at(a, d, c, rule));
  const r = (await call(b, 'rules_for_me', l)) as any[];
  return { b, a, l, r, top: r.reduce((m, x) => (RANK[x.level] > RANK[m] ? x.level : m), 'ok'), hit: (code: string) => r.find((x) => x.code === code)?.level };
}

test('T01 ดึกต่อเช้า ห้ามตามกฎหอ และเกิน 12 ชม.', async () => { const x = await board([[`${Y1}-01-05`, 'ด']], `${Y1}-01-05`, 'ช'); assert.deepEqual([x.top, x.hit('W-01'), x.hit('N-01')], ['block', 'block', 'warn']); });
test('T02 ควงเช้าบ่ายก่อนบังคับใช้ เตือน', async () => { const x = await board([[`${Y1}-01-05`, 'ช']], `${Y1}-01-05`, 'บ'); assert.deepEqual([x.top, x.hit('N-01'), x.hit('W-04')], ['warn', 'warn', 'warn']); assert.match(x.r.find((h) => h.code === 'N-01').message, /16 ชม\./); });
test('T03 ควงเช้าบ่ายหลัง 16 มี.ค. 2570 ห้าม', async () => { const x = await board([[`${Y1}-04-05`, 'ช']], `${Y1}-04-05`, 'บ'); assert.deepEqual([x.top, x.hit('N-01')], ['block', 'block']); });
test('T04 ควงบ่ายดึกข้ามเที่ยงคืน นับจากเวลาจริง', async () => { const x = await board([[`${Y1}-01-05`, 'บ']], `${Y1}-01-06`, 'ด'); assert.deepEqual([x.top, x.hit('N-01')], ['warn', 'warn']); });
test('T05 บ่ายต่อเช้า ต้องให้หัวหน้าพิจารณา', async () => { const x = await board([[`${Y1}-01-05`, 'บ']], `${Y1}-01-06`, 'ช'); assert.deepEqual([x.top, x.hit('W-02'), x.hit('N-03')], ['override', 'override', 'warn']); assert.match(x.r.find((h) => h.code === 'N-03').message, /8 ชม\./); });
test('T06 บ่ายต่อเช้าหลังบังคับใช้ ห้าม', async () => { const x = await board([[`${Y1}-04-05`, 'บ']], `${Y1}-04-06`, 'ช'); assert.equal(x.hit('N-03'), 'block'); });
test('T07 ลงดึกขึ้นบ่าย ไม่ใช่ควง พัก 8 ชม.', async () => { const x = await board([[`${Y1}-01-05`, 'ด']], `${Y1}-01-05`, 'บ'); assert.deepEqual([x.top, x.r.map((h) => h.code)], ['warn', ['N-03']]); });
test('T08 ช+บ แล้วด ต่อเนื่อง 24 ชม. ห้าม', async () => { const x = await board([[`${Y1}-01-05`, 'ช'], [`${Y1}-01-05`, 'บ']], `${Y1}-01-06`, 'ด'); assert.deepEqual([x.top, x.hit('W-03')], ['block', 'block']); });
test('T09 N12 ต่อ D12 ต่อเนื่อง 24 ชม. ห้าม', async () => { const x = await board([[`${Y1}-01-05`, 'N12']], `${Y1}-01-06`, 'D12'); assert.equal(x.hit('W-03'), 'block'); });
test('T10 เวร 12 ชม. 4 วันติด: เตือนก่อนบังคับใช้ ห้ามหลังบังคับใช้', async () => {
  const x = await board([[`${Y1}-01-05`, 'N12'], [`${Y1}-01-06`, 'N12'], [`${Y1}-01-07`, 'N12']], `${Y1}-01-08`, 'N12');
  assert.deepEqual([x.top, x.hit('N-05')], ['warn', 'warn']); assert.equal(x.hit('W-05'), undefined); // เวรกลางคืน 12 ชม. ไม่นับเป็นเวรดึก 8 ชม.
  const y = await board([[`${Y1}-04-05`, 'N12'], [`${Y1}-04-06`, 'N12'], [`${Y1}-04-07`, 'N12']], `${Y1}-04-08`, 'N12');
  assert.equal(y.hit('N-05'), 'block');
});
test('T11 ดึกคืนที่ 4 ติดกัน', async () => { const x = await board([[`${Y1}-01-05`, 'ด'], [`${Y1}-01-06`, 'ด'], [`${Y1}-01-07`, 'ด']], `${Y1}-01-08`, 'ด'); assert.deepEqual([x.top, x.hit('W-05')], ['override', 'override']); });
test('T12 ลงดึกสองคืนแล้วขึ้นเช้าโดยไม่มีวันหยุด', async () => { const x = await board([[`${Y1}-01-05`, 'ด'], [`${Y1}-01-06`, 'ด']], `${Y1}-01-07`, 'ช'); assert.deepEqual([x.top, x.hit('W-06')], ['override', 'override']); });
test('T13 ทำงานวันที่ 7 ติดกัน', async () => { const x = await board([1, 2, 3, 4, 5, 6].map((d) => [`${Y1}-01-0${d}`, 'ช'] as [string, string]), `${Y1}-01-07`, 'ช'); assert.deepEqual([x.top, x.hit('W-07')], ['override', 'override']); });
test('T14 ปฐมนิเทศห้ามควง', async () => {
  await at(await nurse({ is_senior: true }), `${Y1}-01-05`, 'บ'); // มีพี่เลี้ยงในผลัด แยกให้เห็นเฉพาะกฎควง
  const x = await board([[`${Y1}-01-05`, 'ช']], `${Y1}-01-05`, 'บ', { is_orientation: true }); assert.deepEqual([x.top, x.hit('W-11'), x.hit('R11')], ['block', 'block', 'warn']);
});
test('T15 นับเวรที่รับไว้แต่ยังรออนุมัติ: ช + ด ที่จองไว้ + บ = 24 ชม.', async () => {
  const b = await nurse(), x = await nurse(), y = await nurse();
  const l1 = await publish(x, await at(x, `${Y0}-12-26`, 'ด')); await accept(b, l1); await call(x, 'sign_listing', l1);
  await at(b, `${Y0}-12-26`, 'ช'); // ผู้จัดตารางเพิ่มภายหลัง
  const l2 = await publish(y, await at(y, `${Y0}-12-26`, 'บ'));
  assert.equal((await call(b, 'rules_for_me', l2)).find((h: any) => h.code === 'W-03')?.level, 'block');
  await assert.rejects(accept(b, l2), code(422, /ต่อเนื่อง 24 ชม/));
});
test('T16 ตรงวันลา', async () => {
  const b = await nurse(); await own(`insert into app.leave_records (ward_id,user_id,leave_type,starts_on,ends_on) values ($1,$2,'vacation','${Y0}-12-26','${Y0}-12-26')`, [ward, b]);
  const a = await nurse(), l = await publish(a, await at(a, `${Y0}-12-26`, 'ด'));
  assert.equal((await call(b, 'rules_for_me', l)).find((h: any) => h.code === 'W-15')?.level, 'block');
});
test('T17 ดึกติดกันสองคืน พัก 16 ชม. ผ่าน', async () => { const x = await board([[`${Y1}-01-05`, 'ด']], `${Y1}-01-06`, 'ด'); assert.deepEqual(x.r, []); });
test('T18 แลกเวร: ตรวจฝั่งผู้ประกาศด้วย', async () => {
  const a = await nurse(), b = await nurse(); await at(a, `${Y1}-01-12`, 'ด');
  const l = await publish(a, await at(a, `${Y1}-01-10`, 'ด'), 'swap', [`${Y1}-01-12`]);
  const mine = await at(b, `${Y1}-01-12`, 'ช');
  const [o] = await as(b, 'select * from app.swap_options($1)', [l]);
  assert.equal(o.entry_id, mine); assert.equal(o.mine.length, 0); assert.equal(o.theirs.find((h: any) => h.code === 'W-01')?.level, 'block');
  await assert.rejects(accept(b, l, mine), code(422, /ผู้ประกาศรับเวรนี้ไม่ได้: ดึกต่อเช้า/));
});
test('T19 หอที่เขียนเวรดึกในช่องวันก่อนหน้า: บ 5 + ด ในช่อง 5 คือควงบ่ายดึก', async () => {
  const x = await board([[`${Y1}-01-05`, 'บ']], `${Y1}-01-05`, 'ด', {}, 'previous_day'); assert.deepEqual([x.top, x.hit('N-01')], ['warn', 'warn']);
});
test('T20 ผลบนกระดานตรงกับตอนอนุมัติ', async () => {
  const x = await board([[`${Y1}-01-15`, 'บ']], `${Y1}-01-16`, 'ช'), strip = (r: any[]) => r.filter((h) => h.level !== 'info').map((h) => [h.code, h.level, h.message]);
  await accept(x.b, x.l); await call(x.a, 'sign_listing', x.l);
  assert.deepEqual(strip((await call(head, 'rules_for_listing', x.l)).taker), strip(x.r));
  assert.ok(x.r.length > 0);
});

test('ตั้งค่ากฎของหอ: ปิดควง = ห้าม เปิดเพดานเวร = เตือน และเวลาทับกันปรับไม่ได้', async () => {
  const save = (rules: object[]) => call(head, 'save_shift_rules', ward, JSON.stringify(rules));
  await assert.rejects(call(await nurse(), 'save_shift_rules', ward, '[]'), code(403));
  await save([{ code: 'W-04', enabled: false, severity: 'warn', params: {} }, { code: 'W-10', enabled: true, severity: 'warn', params: { max_shifts: 1 } }, { code: 'W-16', enabled: false, severity: 'info', params: {} }]);
  const x = await board([[`${Y1}-02-05`, 'ช']], `${Y1}-02-05`, 'บ');
  assert.deepEqual([x.hit('W-04'), x.hit('W-10')], ['block', 'warn']);
  assert.deepEqual(await own(`select enabled, severity from app.ward_shift_rules where ward_id=$1 and rule_code='W-16'`, [ward]), [{ enabled: true, severity: 'block' }]);
  await assert.rejects(save([{ code: 'W-10', enabled: true, severity: 'warn', params: { max_shifts: null } }]), code(422, /ต้องใส่จำนวน/));
  await save([{ code: 'W-04', enabled: true, severity: 'warn', params: {} }, { code: 'W-10', enabled: false, severity: 'warn', params: { max_shifts: null } }]);
  assert.equal((await own(`select count(*)::int n from app.audit_log where table_name='ward_shift_rules'`))[0].n > 0, true);
});

test('ระดับเกณฑ์ประเทศก่อนบังคับใช้ หอยกขึ้นเองได้', async () => {
  await own(`update app.wards set national_level='override' where id=$1`, [ward]);
  const x = await board([[`${Y1}-02-10`, 'ช']], `${Y1}-02-10`, 'บ'); assert.equal(x.hit('N-01'), 'override');
  await own(`update app.wards set national_level='warn' where id=$1`, [ward]);
});

test('ตรวจตารางทั้งเดือน: รายงานครั้งเดียวต่อเรื่อง และหัวหน้าเวรที่ไม่มีคุณสมบัติ', async () => {
  const b = await nurse(); await at(b, `${Y1}-02-20`, 'ด'); await at(b, `${Y1}-02-20`, 'ช');
  const ic = await nurse(); await own(`insert into app.roster_entries (ward_id,user_id,duty_date,shift_template_id,period,is_incharge,source) select $1,$2,'${Y1}-02-21',t.id,app._shift_period(t,'${Y1}-02-21','same_day'),true,'master' from app.shift_templates t where t.ward_id=$1 and t.code='ช'`, [ward, ic]);
  const r = await as(head, `select user_id, duty_date::text d, code, level from app.check_roster_month($1, '${Y1}-02-01')`, [ward]);
  const mine = r.filter((h) => h.user_id === b);
  assert.deepEqual(mine.filter((h) => h.code === 'W-01'), [{ user_id: b, d: `${Y1}-02-20`, code: 'W-01', level: 'block' }]);
  assert.equal(mine.filter((h) => h.code === 'N-01').length, 1);
  assert.ok(r.some((h) => h.user_id === ic && h.code === 'W-13'));
  await assert.rejects(as(await nurse(), `select * from app.check_roster_month($1, '${Y1}-02-01')`, [ward]), code(403));
});

test('ไม่มีการขายเวรและกระเป๋าเงินเหลืออยู่', async () => {
  for (const t of ['listing_prices', 'payments', 'wallets', 'wallet_entries', 'payment_slips']) assert.equal((await own(`select to_regclass('app.${t}') r`))[0].r, null, t);
  for (const f of ['sell_shift', 'wallet_move', 'pay_now', 'accept_priced']) assert.equal((await own(`select count(*)::int n from pg_proc where proname=$1`, [f]))[0].n, 0, f);
});

test('เวรของฉัน: เวรที่เกินเกณฑ์มีธง และวันที่รับเพิ่มได้ใช้กฎเดียวกับกดรับ', async () => {
  const b = await nurse(); await at(b, `${Y1}-01-12`, 'บ'); await at(b, `${Y1}-01-13`, 'ด'); await at(b, `${Y1}-01-20`, 'ช');
  const flags = await as(b, `select f.*, e.duty_date::text d from app.my_shift_flags('${Y1}-01-01') f join app.roster_entries e on e.id = f.entry_id`);
  assert.deepEqual([...new Set(flags.map((f) => f.d))], [`${Y1}-01-13`]); assert.ok(flags.some((f) => f.code === 'N-01' && f.level === 'warn'));
  const opt = Object.fromEntries((await as(b, `select day::text || code k, level from app.my_day_options('${Y1}-01-01') where day in ('${Y1}-01-20','${Y1}-01-21','${Y1}-01-22')`)).map((o) => [o.k, o.level]));
  assert.equal(opt[`${Y1}-01-20ช`], 'block'); // ทับเวรตัวเอง
  assert.equal(opt[`${Y1}-01-20ด`], 'block'); // ดึกต่อเช้า
  assert.equal(opt[`${Y1}-01-20บ`], 'warn'); // ควงเช้าบ่าย 16 ชม. ก่อนบังคับใช้
  assert.equal(opt[`${Y1}-01-22ช`], 'ok');
  // ตรงกับผลตอนกดรับจริง
  const a = await nurse(), l = await publish(a, await at(a, `${Y1}-01-20`, 'บ'));
  const top = (await call(b, 'rules_for_me', l) as any[]).reduce((m, x) => (RANK[x.level] > RANK[m] ? x.level : m), 'ok');
  assert.equal(top, opt[`${Y1}-01-20บ`]);
  assert.equal((await as(await nurse({ takes_shifts: false }), `select count(*)::int n from app.my_day_options('${Y1}-01-01')`))[0].n, 0);
});
