// เดินตามบทบาทและรายการปรับปรุง 20 ธ.ค. 2569 บน build ที่ใช้จริง (npm run start:local): npx tsx tests/walk-roles.ts [โฟลเดอร์เก็บภาพ]
import assert from 'node:assert/strict';
import { chromium, type Page } from 'playwright';
import { Client } from 'pg';
import { localUrl } from '../scripts/localdb.ts';
import { DEMO_PASSWORD, DEMO_PIN } from '../scripts/seed.ts';

const base = process.env.BASE ?? 'http://localhost:3000', dir = process.argv[2];
const db = new Client({ connectionString: localUrl(process.env.LOCAL_DB_NAME ?? 'shift_dev') }); await db.connect();
const all = async (sql: string, v: unknown[] = []) => (await db.query(sql, v)).rows, one = async (sql: string, v: unknown[] = []) => (await all(sql, v))[0];
const browser = await chromium.launch().catch(() => chromium.launch({ channel: 'chrome' }));
const problems: string[] = [], headers = { origin: base };
const watch = (page: Page) => { page.on('pageerror', (e) => problems.push(`pageerror ${page.url()} ${e.message}`)); page.on('console', (m) => m.type() === 'error' && !/4\d\d/.test(m.text()) && problems.push(`console ${page.url()} ${m.text().slice(0, 200)}`)); };
async function login(no: string, width = 375, height = 812) {
  const page = await (await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1.5, locale: 'th-TH' })).newPage(); watch(page);
  await page.goto(base + '/login'); await page.locator('[name=no]').fill(no); await page.locator('[name=pw]').fill(DEMO_PASSWORD); await page.getByRole('button', { name: 'เข้าสู่ระบบ' }).click(); await page.waitForURL((u) => u.pathname !== '/login'); await page.waitForLoadState('networkidle');
  return page;
}
const shot = async (p: Page, name: string, full = true) => { if (dir) await p.screenshot({ path: `${dir}/${name}.png`, fullPage: full }); };
const go = async (p: Page, path: string, name?: string) => {
  const r = await p.goto(base + path, { waitUntil: 'networkidle' }); if (r!.status() >= 400) problems.push(`${r!.status()} ${path}`);
  const over = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth); if (over > 0) problems.push(`ล้นขอบ ${over}px ${path}`);
  const cut = await p.evaluate(() => [...document.querySelectorAll('.nav a span:not(.sr):not(.badge), .seg a')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && (r.right > innerWidth + 1 || r.left < -1); }).map((e) => e.textContent)); if (cut.length) problems.push(`ถูกตัด ${cut} ${path}`);
  if (name) await shot(p, name);
};
const dlg = (p: Page) => p.locator('dialog[open]');
const tabs = (p: Page) => p.locator('.nav a').count();
const ward = (await one(`select id from app.wards where code='MEDM'`)).id, no = async (where: string) => (await one(`select u.id, u.employee_no n, coalesce(u.nickname,u.full_name) name from app.users u where u.ward_id=$1 and u.status='active' and ${where} order by u.employee_no limit 1`, [ward]));
const role = (r: string) => `exists (select 1 from app.user_roles r where r.user_id=u.id and r.role='${r}')`;

// B-23: build ที่ใช้จริงไม่มีทางลัดเข้าบัญชีทดลอง แม้ตั้ง DEMO_MODE
const anon = await (await browser.newContext()).newPage(); await anon.goto(base + '/login');
assert.equal(await anon.getByText('ทดลองใช้ด้วยข้อมูลสมมติ').count(), 0);
assert.equal((await anon.request.post(base + '/api/auth/demo', { data: { userId: (await no(role('ward_head'))).id }, headers })).status(), 404);

// B-07 B-08: การเงินเข้าหน้าสรุปเบิกทันที
const fin = await no(role('finance')), F = await login(fin.n);
await F.waitForURL('**/ward/payroll'); await F.locator('.kpis').waitFor(); assert.ok(await tabs(F) <= 5); await shot(F, 'r01-finance');
for (const p of ['/board', '/summary', '/requests', '/']) { await F.goto(base + p); assert.equal(new URL(F.url()).pathname, '/ward/payroll', p); }
await go(F, '/ward'); await go(F, '/menu', 'r02-finance-menu'); 

// B-09 B-17: หน้าแรกหัวหน้า
const head = await no(role('ward_head')), H = await login(head.n);
assert.equal(new URL(H.url()).pathname, '/'); await H.getByRole('heading', { name: /^รออนุมัติ/ }).waitFor(); assert.equal(await tabs(H), 5); assert.equal(await H.getByText('ยังไม่มีเวรข้างหน้า').count(), 0); await go(H, '/', 'r03-head-home');
await go(H, '/board', 'r04-head-board'); assert.ok(await H.getByText('คุณเป็นผู้อนุมัติของหอนี้').isVisible()); assert.equal(await H.getByText(/คุณรับเวรนี้ได้|รับได้ มีคำเตือน/).count(), 0);
assert.equal(await H.getByText('ขายเวร').count(), 0, 'B-24');
await go(H, '/approvals', 'r05-approvals'); await go(H, '/ward/sales', 'r06-transfers'); await go(H, '/ward', 'r07-day'); assert.ok(await H.locator('.people').first().isVisible());
await go(H, '/ward?v=month', 'r08-month'); await H.getByLabel('คำสั่งเพิ่มเติม').click(); await H.waitForTimeout(100); await shot(H, 'r09-more', false);
for (const p of ['/ward/members', '/ward/settings', '/ward/import', '/notifications', '/menu']) await go(H, p);

// B-03: คำขอที่เกินชั่วโมงต้องพิมพ์เหตุผล
const over = (await all(`select id from app.listings where ward_id=$1 and status='pending_approval' and starts_at>now()`, [ward]));
let tested = false;
for (const l of over) {
  await go(H, `/listing/${l.id}`); const b = H.getByRole('button', { name: 'อนุมัติ', exact: true });
  if (await b.isDisabled()) { assert.ok(await H.getByText(/อนุมัติไม่ได้จนกว่า/).isVisible()); await shot(H, 'r10-blocked'); continue; }
  if (tested || !(await H.getByText(/ต้องพิมพ์เหตุผล/).count())) continue;
  assert.equal((await H.request.post(`${base}/api/listings/${l.id}/approve`, { data: { pin: DEMO_PIN }, headers })).status(), 422);
  await b.click(); await dlg(H).locator('textarea').fill('สั้น'); await dlg(H).locator('.pin').fill(DEMO_PIN); assert.ok(await dlg(H).getByRole('button', { name: 'อนุมัติ', exact: true }).isDisabled());
  await dlg(H).locator('textarea').fill('หาคนอื่นแทนไม่ได้ ตรวจเวลาพักแล้ว'); await H.waitForTimeout(250); await shot(H, 'r11-override', false); await dlg(H).getByRole('button', { name: 'อนุมัติ', exact: true }).click(); await H.getByText('อนุมัติแล้ว', { exact: true }).first().waitFor(); tested = true;
}
console.log('ลองอนุมัติแบบต้องมีเหตุผล:', tested ? 'ใช่' : 'ไม่มีคำขอแบบนี้ในชุดข้อมูล');

// B-06: สแกนก่อน แล้วยืนยันที่เหลือ ยอดต้องไม่เป็นศูนย์
const month = (await one(`select to_char(app.month_of(app.today()) - interval '1 month','YYYY-MM') m`)).m;
const es = await all(`select u.employee_no n, to_char((lower(e.period) - interval '10 minutes') at time zone 'Asia/Bangkok','DD/MM/') || (extract(year from lower(e.period) at time zone 'Asia/Bangkok')::int + 543) || to_char((lower(e.period) - interval '10 minutes') at time zone 'Asia/Bangkok',' HH24:MI') t
  from app.roster_entries e join app.users u on u.id=e.user_id where e.ward_id=$1 and e.is_active and e.duty_status='scheduled' and upper(e.period)<=now() and app.month_of(e.duty_date)=$2 order by e.period limit 20`, [ward, month + '-01']);
if (es.length) {
  await go(H, `/ward/payroll?month=${month}`, 'r12-payroll-before'); await H.getByText('ยืนยันจากไฟล์เครื่องสแกน').click();
  await H.locator('input[type=file]').setInputFiles({ name: 'scan.csv', mimeType: 'text/csv', buffer: Buffer.from('\uFEFFรหัสพนักงาน,วันเวลา\r\n' + es.map((e) => `${e.n},${e.t}`).join('\r\n')) });
  await H.getByText(/^ตรงกับตาราง \d+ เวร/).waitFor(); await shot(H, 'r13-scan'); await H.getByRole('button', { name: /เวรที่ตรง$/ }).click(); await H.getByText(/^ยืนยันแล้ว \d+ เวร/).waitFor();
  await go(H, `/ward/payroll?month=${month}`); await H.getByRole('button', { name: /^ยืนยัน \d+ เวรที่จบแล้ว/ }).click(); await dlg(H).locator('.pin').fill(DEMO_PIN); await dlg(H).getByRole('button', { name: /^ยืนยัน/ }).click(); await dlg(H).waitFor({ state: 'detached' }); await go(H, `/ward/payroll?month=${month}`, 'r14-payroll-after');
  const [a, b] = await H.locator('.kpis b').allInnerTexts(); assert.ok(parseFloat(a.replace(/,/g, '')) > 0); assert.equal(a, b, 'ยืนยันครบแล้ว ยอดยืนยันต้องเท่าประมาณการ');
}

// B-05 B-11 B-13: พยาบาล
const nurse = await no(`u.is_orientation`), N = await login(nurse.n); assert.equal(await tabs(N), 4);
await go(N, '/', 'r15-nurse-home'); await go(N, '/board', 'r16-nurse-board'); assert.equal(await N.getByText('ประเภทการจ้างต่างกัน').count(), 0);
await go(N, '/notifications', 'r17-notices'); await N.getByRole('button', { name: 'เฉพาะเวรด่วนที่รับได้' }).click(); await N.locator('[aria-pressed=true]', { hasText: 'เฉพาะเวรด่วนที่รับได้' }).waitFor(); assert.equal((await one('select notify_scope s from app.users where id=$1', [nurse.id])).s, 'urgent');
const closed = await one(`select id from app.listings where ward_id=$1 and status<>'open' and $2 not in (poster_id, coalesce(taker_id, poster_id)) limit 1`, [ward, nurse.id]);
await go(N, `/listing/${closed.id}`); assert.equal(await N.getByRole('button', { name: 'รับเวรนี้' }).count(), 0); assert.ok(await N.getByText(/เวรนี้มีคนรับแล้ว|ประกาศนี้ปิดแล้ว/).isVisible());
for (const p of ['/ward', '/requests', '/summary', '/menu']) await go(N, p);
const sch = await no(role('scheduler')), C = await login(sch.n); assert.equal(await tabs(C), 5); await go(C, '/ward/members', 'r18-members'); assert.equal(await C.locator('select[name=userId] option', { hasText: 'ประภาส' }).count(), 0);

// กฎลำดับเวร: หน้าตั้งค่า บันทึกได้ และตารางหอไฮไลต์ช่องที่ผิดกฎ
await go(H, '/ward/settings', 'r19-rules'); await H.getByLabel('ระดับของ W-02').selectOption('block'); await H.getByRole('button', { name: 'บันทึกกฎของหอ' }).click(); await H.getByText('บันทึกแล้ว').waitFor();
assert.equal((await one(`select severity from app.ward_shift_rules where ward_id=$1 and rule_code='W-02'`, [ward])).severity, 'block');
await H.getByLabel('ระดับของ W-02').selectOption('override'); await H.getByRole('button', { name: 'บันทึกกฎของหอ' }).click(); await H.getByText('บันทึกแล้ว').waitFor();
const bad = await one(`select e.user_id, e.duty_date::text d from app.roster_entries e join app.users u on u.id=e.user_id join app.shift_templates t on t.id=e.shift_template_id where e.ward_id=$1 and e.is_active and t.code='ด' and u.position='RN'
  and e.duty_date > app.today()+3 and not exists (select 1 from app.roster_entries x where x.user_id=e.user_id and x.duty_date=e.duty_date and x.id<>e.id and x.is_active) order by e.period limit 1`, [ward]);
const tpl = (await one(`select id from app.shift_templates where ward_id=$1 and code='ช'`, [ward])).id;
await db.query(`insert into app.roster_entries (ward_id,user_id,duty_date,shift_template_id,period,source) select $1,$2,$3::date,t.id,app._shift_period(t,$3::date,'same_day'),'admin_edit' from app.shift_templates t where t.id=$4`, [ward, bad.user_id, bad.d, tpl]);
const W2 = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage(); watch(W2); await W2.goto(base + '/login'); await W2.locator('[name=no]').fill(head.n); await W2.locator('[name=pw]').fill(DEMO_PASSWORD); await W2.getByRole('button', { name: 'เข้าสู่ระบบ' }).click(); await W2.waitForURL((u) => u.pathname !== '/login');
await W2.goto(`${base}/ward?month=${bad.d.slice(0, 7)}&v=month`, { waitUntil: 'networkidle' }); assert.ok(await W2.locator('.roster button.rv-block').count() > 0); await shot(W2, 'r20-highlight', false);

// B-25: มือถือ 3G ช้า (ตามค่า Slow 3G เดิมของ Lighthouse: 1.6 Mbps, 150 ms, CPU ช้าลง 4 เท่า)
for (const [p, path] of [[N, '/'], [N, '/board'], [H, '/'], [H, '/ward']] as const) {
  const page = await p.context().newPage(), c = await page.context().newCDPSession(page);
  await c.send('Network.enable'); await c.send('Network.setCacheDisabled', { cacheDisabled: true }); await c.send('Network.emulateNetworkConditions', { offline: false, latency: 150, downloadThroughput: 1.6e6 / 8, uploadThroughput: 750e3 / 8 }); await c.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  await page.addInitScript(() => { new PerformanceObserver((l) => { (window as any).lcp = l.getEntries().at(-1)!.startTime; }).observe({ type: 'largest-contentful-paint', buffered: true }); });
  await page.goto(base + path, { waitUntil: 'load' }); await page.waitForTimeout(800);
  const r = await page.evaluate(() => ({ ttfb: Math.round((performance.getEntriesByType('navigation')[0] as any).responseStart), lcp: Math.round((window as any).lcp) })); console.log('3G', p === H ? 'หัวหน้า' : 'พยาบาล', path, r); await page.close();
}
await browser.close(); await db.end();
console.log(problems.length ? 'พบปัญหา:\n' + [...new Set(problems)].join('\n') : 'บทบาท: ผ่านทุกขั้น ไม่มีข้อผิดพลาดในหน้าเว็บ');
process.exit(problems.length ? 1 : 0);
