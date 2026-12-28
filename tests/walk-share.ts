// ทดสอบ npm run share ผ่านที่อยู่เครือข่ายจริง (ไม่ใช่ localhost): BASE=http://<ip>:<port> HEAD_SECRET=<รหัส> NURSE_PASSWORD=<รหัส> npx tsx tests/walk-share.ts
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { Client } from 'pg';
import { localUrl } from '../scripts/localdb.ts';
import { DEMO_PASSWORD, DEMO_PIN } from '../scripts/seed.ts';

const base = process.env.BASE!, secret = process.env.HEAD_SECRET!, nurse = process.env.NURSE_PASSWORD ?? DEMO_PASSWORD;
assert.ok(!/localhost|127\.0\.0\.1/.test(base));
const db = new Client({ connectionString: localUrl(process.env.LOCAL_DB_NAME ?? 'shift_dev') }); await db.connect();
const one = async (sql: string, v: unknown[] = []) => (await db.query(sql, v)).rows[0];
const browser = await chromium.launch().catch(() => chromium.launch({ channel: 'chrome' })), headers = { origin: base };
const problems: string[] = [];
const W = `(select id from app.wards where code='MEDM')`, head = (await one(`select u.employee_no n from app.users u join app.user_roles r on r.user_id=u.id where r.ward_id=${W} and r.role='ward_head' and r.valid_to is null`)).n;

const anon = await (await browser.newContext()).newPage(); await anon.goto(base + '/login');
assert.equal(await anon.evaluate(() => window.isSecureContext), false); // เงื่อนไขเดียวกับเครื่องอื่น
assert.equal(await anon.getByText('ทดลองใช้ด้วยข้อมูลสมมติ').count(), 0);
const tryLogin = async (employeeNo: string, password: string) => (await anon.request.post(base + '/api/auth/login', { data: { employeeNo, password }, headers })).status();
assert.equal(await tryLogin(head, DEMO_PASSWORD), 401, 'รหัสทดลองร่วมต้องเข้าบัญชีหัวหน้าไม่ได้');
assert.equal(await tryLogin(head, nurse), 401, 'รหัสพยาบาลต้องเข้าบัญชีหัวหน้าไม่ได้');
assert.equal((await anon.request.post(base + '/api/auth/demo', { data: { userId: crypto.randomUUID() }, headers })).status(), 404);

async function open(no: string, pw: string) {
  const p = await (await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'th-TH' })).newPage(); p.on('pageerror', (e) => problems.push(e.message));
  await p.goto(base + '/login'); await p.locator('[name=no]').fill(no); await p.locator('[name=pw]').fill(pw); await p.getByRole('button', { name: 'เข้าสู่ระบบ' }).click(); await p.waitForURL((u) => u.pathname !== '/login'); await p.waitForLoadState('networkidle'); return p;
}
const dlg = (p: any) => p.locator('dialog[open]');
// พยาบาลลงประกาศ → อีกคนรับ → ลงนาม → หัวหน้าอนุมัติด้วยรหัสของตัวเอง ทุกปุ่มกดผ่านหน้าเว็บ
const e = await one(`select e.id, e.user_id, e.duty_date::text d, t.name, u.employee_no n from app.roster_entries e join app.users u on u.id=e.user_id join app.shift_templates t on t.id=e.shift_template_id
  where e.ward_id=${W} and e.is_active and u.position='RN' and not e.is_incharge and not app._is_head(u.id,e.ward_id) and e.duty_date between app.today()+4 and app.today()+25 and not exists (select 1 from app.entry_claims c where c.roster_entry_id=e.id)
  and exists (select 1 from app.users t2 where t2.ward_id=e.ward_id and t2.status='active' and t2.id<>e.user_id and not app._is_head(t2.id,e.ward_id) and not app._has_block(app._check_rules(t2.id,e.id,null,null))) order by e.period limit 1`);
const A = await open(e.n, nurse); await A.goto(`${base}/?month=${e.d.slice(0, 7)}`, { waitUntil: 'networkidle' });
await A.locator(`.cal button.d[aria-label*="เวร${e.name}"]`).filter({ hasText: new RegExp(`^${+e.d.slice(8)}\\D`) }).click(); await A.getByRole('button', { name: 'หาคนอยู่แทน' }).click(); await A.getByRole('button', { name: 'ลงประกาศ', exact: true }).click(); await A.waitForURL('**/listing/*');
const id = A.url().split('/').pop()!;
const b = (await one(`select u.employee_no n from app.users u where u.ward_id=${W} and u.status='active' and u.id<>$1 and not app._is_head(u.id,u.ward_id) and not app._has_block(app._check_rules(u.id,$2,null,$3)) order by 1 limit 1`, [e.user_id, e.id, id])).n;
const B = await open(b, nurse); await B.goto(`${base}/listing/${id}`, { waitUntil: 'networkidle' }); await B.getByRole('button', { name: 'รับเวรนี้' }).click(); await dlg(B).locator('.pin').fill(DEMO_PIN); await dlg(B).getByRole('button', { name: 'รับเวรนี้', exact: true }).click(); await B.getByText('รอผู้ประกาศลงนาม', { exact: true }).waitFor();
await A.reload({ waitUntil: 'networkidle' }); await A.getByRole('button', { name: 'ลงนามและส่ง' }).click(); await dlg(A).locator('.pin').fill(DEMO_PIN); await dlg(A).getByRole('button', { name: 'ลงนามและส่ง' }).click(); await A.getByText('รอหัวหน้าหออนุมัติ', { exact: true }).waitFor();
const H = await open(head, secret); await H.goto(`${base}/listing/${id}`, { waitUntil: 'networkidle' });
const approve = async (pin: string) => { if (!(await dlg(H).count())) await H.getByRole('button', { name: 'อนุมัติ', exact: true }).click(); const why = dlg(H).locator('textarea'); if (await why.count()) await why.fill('หาคนอื่นแทนไม่ได้ ตรวจเวลาพักแล้ว'); await dlg(H).locator('.pin').fill(pin); await dlg(H).getByRole('button', { name: 'อนุมัติ', exact: true }).click(); };
await approve(DEMO_PIN); await H.getByText('PIN ไม่ถูกต้อง').waitFor(); await approve(secret); await H.getByText('อนุมัติแล้ว', { exact: true }).first().waitFor();
const doc = await one('select id, verify_token v from app.documents where listing_id=$1', [id]);
assert.equal((await A.request.get(`${base}/api/documents/${doc.id}/pdf`)).status(), 200); assert.equal((await anon.goto(`${base}/verify/${doc.v}`))!.status(), 200);
await browser.close(); await db.end(); assert.deepEqual(problems, []);
console.log('แชร์ในเครือข่าย: ผ่านทุกขั้น'); process.exit(0);
