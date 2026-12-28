// เดินเรื่องจริงผ่านเบราว์เซอร์ ต้องเปิด npm run dev:reset ไว้ก่อน: npx tsx tests/walk.ts [โฟลเดอร์เก็บภาพ]
import assert from 'node:assert/strict';
import { chromium, type Page } from 'playwright';
import { Client } from 'pg';
import { localUrl } from '../scripts/localdb.ts';
import { DEMO_PASSWORD, DEMO_PIN } from '../scripts/seed.ts';

const base = process.env.BASE ?? 'http://localhost:3000', dir = process.argv[2];
const db = new Client({ connectionString: localUrl(process.env.LOCAL_DB_NAME ?? 'shift_dev') }); await db.connect();
const one = async (sql: string, v: unknown[] = []) => (await db.query(sql, v)).rows[0];
const browser = await chromium.launch().catch(() => chromium.launch({ channel: 'chrome' }));
const problems: string[] = [];

async function login(userId: string, opts: { width?: number; dark?: boolean } = {}) {
  const ctx = await browser.newContext({ viewport: { width: opts.width ?? 390, height: 844 }, deviceScaleFactor: 1.5, colorScheme: opts.dark ? 'dark' : 'light', locale: 'th-TH' });
  const r = await ctx.request.post(base + '/api/auth/login', { data: { employeeNo: (await one('select employee_no n from app.users where id=$1', [userId])).n, password: DEMO_PASSWORD }, headers: { origin: base } });
  assert.equal(r.status(), 200);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => problems.push(`pageerror ${page.url()} ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && !/422/.test(m.text()) && !/ERR_INTERNET/.test(m.text()) && problems.push(`console ${page.url()} ${m.text().slice(0, 300)}`));
  return page;
}
const go = async (p: Page, path: string, name?: string) => {
  const r = await p.goto(base + path, { waitUntil: 'networkidle' });
  if (r!.status() >= 400) problems.push(`${r!.status()} ${path}`);
  const over = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  if (over > 0) problems.push(`ล้นขอบ ${over}px ${path} @${p.viewportSize()!.width}`);
  if (name) await shot(p, name);
};
const shot = async (p: Page, name: string, full = true) => { if (dir) await p.screenshot({ path: `${dir}/${name}.png`, fullPage: full }); };
const pin = async (p: Page, button: string) => { const why = p.locator('dialog[open] textarea'); if (await why.count()) await why.fill('หาคนอื่นแทนไม่ได้ ตรวจเวลาพักแล้ว'); await p.locator('dialog[open] .pin').fill(DEMO_PIN); await p.locator('dialog[open]').getByRole('button', { name: button, exact: true }).click(); };

const head = (await one(`select user_id id from app.user_roles r join app.wards w on w.id=r.ward_id where w.code='MEDM' and role='ward_head'`)).id;
// ผู้ประกาศ: คนที่มีเวรอีก 4–9 วันซึ่งยังไม่ผูกประกาศ
const e = await one(`select e.id, e.user_id, e.duty_date::text d, t.name from app.roster_entries e join app.users u on u.id=e.user_id join app.shift_templates t on t.id=e.shift_template_id
  where e.is_active and u.position='RN' and not e.is_incharge and e.duty_date between app.today()+4 and app.today()+9 and not exists (select 1 from app.entry_claims c where c.roster_entry_id=e.id) order by e.duty_date, u.employee_no limit 1`);

const A = await login(e.user_id);
await go(A, '/', '01-home');
await go(A, `/?month=${e.d.slice(0, 7)}`);
await A.locator(`.cal button.d[aria-label*="เวร${e.name}"]`).filter({ hasText: new RegExp(`^${+e.d.slice(8)}\\D`) }).click();
await A.getByRole('button', { name: 'ขอแลกเวร' }).click(); await A.waitForTimeout(250); await shot(A, '02-quickpost', false);
await A.getByRole('button', { name: 'หาคนอยู่แทน' }).click();
await A.getByRole('button', { name: 'ลงประกาศ', exact: true }).click();
await A.waitForURL('**/listing/*'); const id = A.url().split('/').pop()!;
await A.getByText('กำลังหาคน').waitFor(); await shot(A, '03-posted');

// ผู้รับ: หาคนที่กฎไม่บล็อก
const b = (await one(`select u.id from app.users u where u.position='RN' and u.status='active' and u.id<>$2 and not exists (select 1 from app.user_roles r where r.user_id=u.id)
  and not app._has_block(app._check_rules(u.id,$1,null,$3)) order by u.employee_no limit 1`, [e.id, e.user_id, id])).id;
const B = await login(b);
await go(B, '/board', '04-board'); await go(B, `/listing/${id}`, '05-listing-taker');
await B.getByRole('button', { name: 'รับเวรนี้' }).click(); await B.waitForTimeout(250); await shot(B, '06-pin', false);
await B.locator('dialog[open] .pin').fill('999999'); await B.locator('dialog[open]').getByRole('button', { name: 'รับเวรนี้', exact: true }).click();
await B.getByText('PIN ไม่ถูกต้อง').waitFor();
await pin(B, 'รับเวรนี้'); await B.getByText('รอผู้ประกาศลงนาม', { exact: true }).waitFor();

await go(A, '/'); await A.getByText('มีคนรับเวรของคุณแล้ว').first().click(); await A.waitForURL('**/listing/*');
await go(A, `/listing/${id}`, '07-sign');
await A.getByRole('button', { name: 'ลงนามและส่ง' }).click(); await pin(A, 'ลงนามและส่ง'); await A.getByText('รอหัวหน้าหออนุมัติ', { exact: true }).waitFor();

const H = await login(head);
await go(H, '/approvals', '08-approvals'); await go(H, `/listing/${id}`, '09-approve');
await H.getByRole('button', { name: 'อนุมัติ', exact: true }).click(); await pin(H, 'อนุมัติ'); await H.getByText('อนุมัติแล้ว', { exact: true }).first().waitFor();
assert.equal((await one(`select user_id from app.roster_entries where listing_id=$1 and is_active`, [id])).user_id, b);
const doc = await one('select id, verify_token from app.documents where listing_id=$1', [id]);
const pdf = await A.request.get(`${base}/api/documents/${doc.id}/pdf`); assert.equal(pdf.status(), 200); assert.equal((await pdf.body()).subarray(0, 4).toString(), '%PDF');
if (dir) (await import('node:fs')).writeFileSync(`${dir}/doc.pdf`, await pdf.body());
const other = (await one(`select id from app.users where position='RN' and status='active' and ward_id=(select ward_id from app.users where id=$1) and id not in ($1,$2,$3) and not exists (select 1 from app.user_roles r where r.user_id=app.users.id) limit 1`, [head, e.user_id, b])).id;
const O = await login(other); assert.equal((await O.request.get(`${base}/api/documents/${doc.id}/pdf`)).status(), 404);
assert.equal((await O.request.get(`${base}/api/ward/exports/payroll.csv`)).status(), 403);
assert.equal((await O.request.post(`${base}/api/listings/${id}/withdraw`, { data: {}, headers: { origin: 'https://evil.example' } })).status(), 403);
await go(O, '/approvals'); assert.equal(new URL(O.url()).pathname, '/');
// งานตามเวลา: Vercel เรียกด้วย GET ตัวตั้งเวลาอื่นเรียกด้วย POST ได้ ทั้งสองแบบต้องมีรหัส (ใส่ CRON_SECRET ให้ตรงกับเว็บเพื่อทดสอบทางที่ผ่าน)
for (const method of ['GET', 'POST']) {
  const cron = async (secret?: string) => (await fetch(`${base}/api/cron`, { method, headers: secret ? { authorization: `Bearer ${secret}` } : {} })).status;
  assert.equal(await cron(), 401); assert.equal(await cron('wrong'), 401);
  if (process.env.CRON_SECRET) assert.equal(await cron(process.env.CRON_SECRET), 200);
}

await go(A, `/verify/${doc.verify_token}`, '10-verify');
for (const [p, n] of [['/requests', '11-requests'], ['/notifications', '12-notifications'], ['/menu', '13-menu'], ['/summary', '14-summary']]) await go(A, p, n);
const prev = (await one(`select to_char(app.month_of(app.today()) - interval '1 month','YYYY-MM') m`)).m;
for (const [p, n] of [['/ward', '15-ward'], ['/ward/members', '16-members'], ['/ward/settings', '17-settings'], ['/ward/import', '18-import'], [`/ward/payroll?month=${prev}`, '19-payroll']]) await go(H, p, n);

// นำเข้า: ส่งออกไฟล์จริงแล้วนำกลับเข้า ต้องไม่มีอะไรเปลี่ยน และไฟล์ที่รหัสผิดต้องบันทึกไม่ได้ (T14)
const x = await H.request.get(`${base}/api/ward/exports/roster.xlsx?month=${prev}`); assert.equal(x.status(), 200);
const up = (buffer: Buffer, name: string, commit = false) => H.request.post(`${base}/api/ward/roster/import`, { headers: { origin: base }, multipart: { month: prev, ...(commit ? { commit: '1' } : {}), file: { name, mimeType: 'application/octet-stream', buffer } } });
const same = await (await up(await x.body(), 'r.xlsx')).json(); assert.equal(same.ok, true, JSON.stringify(same)); assert.equal(same.changed, 0);
const days = Array.from({ length: new Date(+prev.slice(0, 4), +prev.slice(5), 0).getDate() }, (_, i) => i + 1);
const row = (no: string, c: string) => [no, 'ชื่อ', ...days.map((d) => (d === 5 ? c : ''))].join(',');
const badFile = await (await up(Buffer.from('\uFEFF' + [['employee_no', 'full_name', ...days].join(','), row('1002', 'ฟ'), row('1003', 'QQ')].join('\r\n')), 'r.csv', true)).json();
assert.equal(badFile.ok, false); assert.equal(badFile.issues.length, 2);

const W = await login(head, { width: 1280 });
for (const [p, n] of [['/', 'd1-home'], ['/ward', 'd2-ward'], [`/ward/payroll?month=${prev}`, 'd3-payroll']]) await go(W, p, n);
await go(W, `/ward?month=${prev}`); await W.getByRole('button', { name: 'ล็อกเดือน' }).click(); await pin(W, 'ล็อกเดือน'); await W.getByText(/^ล็อกเมื่อ/).waitFor(); await shot(W, 'd4-locked', false);
const csv = await (await W.request.get(`${base}/api/ward/exports/payroll.csv?month=${prev}`)).text(); assert.ok(csv.startsWith('\uFEFFemployee_no,')); assert.ok(csv.split('\r\n').length > 20);
await W.locator('.roster td button').nth(12).click(); await W.waitForTimeout(250); await shot(W, 'd5-cell', false);
const D = await login(b, { dark: true }); await go(D, '/', 'n1-home'); await go(D, '/board', 'n2-board');
const N = await login(b, { width: 320 }); for (const p of ['/', '/board', `/listing/${id}`, '/menu', '/summary', '/requests', '/ward']) await go(N, p);

// สมัครสมาชิกใหม่
const rc = await browser.newContext({ viewport: { width: 390, height: 844 } }); const R = await rc.newPage(); await R.goto(base + '/register');
const no = 'W' + Date.now().toString().slice(-6);
for (const [k, v] of Object.entries({ invite: (await one(`select code from app.ward_invites limit 1`)).code, employeeNo: no, fullName: 'ทดสอบ สมัครใหม่', nickname: 'ใหม่', password: 'walk-test-password', password2: 'walk-test-password', pin: '482913' })) await R.locator(`[name=${k}]`).fill(v);
await R.locator('[name=privacy]').check(); await R.getByRole('button', { name: 'สมัคร', exact: true }).click(); await R.getByText('รอหัวหน้าหอยืนยัน').waitFor();
await R.goto(base + '/board'); assert.equal(new URL(R.url()).pathname, '/pending');
await go(H, '/ward/members'); await H.locator('.card', { hasText: no }).getByRole('button', { name: 'ยืนยัน' }).click(); await H.locator('.card', { hasText: no }).waitFor({ state: 'detached' });
await R.goto(base + '/'); await R.getByText('ยังไม่มีเวรข้างหน้า').waitFor();

// เปลี่ยน PIN และดูเวรตอนออฟไลน์
await go(R, '/menu'); await R.getByText('เปลี่ยนรหัสผ่านหรือ PIN').click(); await R.locator('[name=current]').fill('walk-test-password'); await R.locator('[name=pin]').fill('593817'); await R.getByRole('button', { name: 'บันทึก', exact: true }).click(); await R.getByText('เปลี่ยนแล้ว').waitFor();
if (await B.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => !!r))) {
  await go(B, '/'); await B.evaluate(() => navigator.serviceWorker.ready); await go(B, '/'); await B.waitForFunction(() => localStorage.getItem('roster'));
  await B.context().setOffline(true); await B.goto(base + '/board').catch(() => {}); await B.getByText('ไม่มีสัญญาณ').waitFor(); assert.ok((await B.locator('li').count()) > 3); await shot(B, 'o1-offline');
  await B.context().setOffline(false); console.log('ออฟไลน์: ใช้ได้');
}
// แตะแจ้งเตือนแล้วตัวเลขต้องหาย แต่แค่เปิดหน้าอื่นต้องไม่หาย
const unread = async () => (await one('select count(*)::int n from app.notifications where user_id=$1 and read_at is null', [other])).n;
const n0 = await unread(); await go(O, '/board'); assert.equal(await unread(), n0); await go(O, '/notifications'); assert.equal(await unread(), n0); await O.getByRole('button', { name: 'อ่านทั้งหมดแล้ว' }).click(); await O.getByRole('button', { name: 'อ่านทั้งหมดแล้ว' }).waitFor({ state: 'detached' }); assert.equal(await unread(), 0);
for (const path of ['/', '/board', `/ward`]) { const t = Date.now(); await B.request.get(base + path); console.log(path, Date.now() - t, 'ms'); }
const S = await login(b); let js = 0; S.on('response', async (r) => { if (r.url().includes('.js')) js += (await r.request().sizes().catch(() => ({ responseBodySize: 0 }))).responseBodySize; }); await go(S, '/'); await S.waitForTimeout(300); console.log('JS หน้าแรก', Math.round(js / 1024), 'KB');

await browser.close(); await db.end();
console.log(problems.length ? 'พบปัญหา:\n' + [...new Set(problems)].join('\n') : 'ผ่านทุกขั้น ไม่มีข้อผิดพลาดในหน้าเว็บ');
process.exit(problems.length ? 1 : 0);
