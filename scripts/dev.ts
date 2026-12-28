// npm run dev = เปิดฐานข้อมูลในเครื่อง ใส่ข้อมูลจำลอง แล้วเปิดเว็บ (dev หรือ start)
// --lan = ให้เครื่องอื่นในเครือข่ายเดียวกันเข้าได้ ใช้กับ start เท่านั้น ทุกคนต้องใส่รหัส (npm run share)
import { execSync, spawn } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { networkInterfaces } from 'node:os';
import * as webpush from 'web-push';
import { ensureDatabase, localUrl, startLocalDb } from './localdb.ts';
import { migrate } from './migrate.ts';
import { DEMO_PASSWORD, seed } from './seed.ts';
import { fixDemo, setHeadSecret, setNursePassword } from './seed-money.ts';

const mode = process.argv[2] === 'start' ? 'start' : 'dev';
const reset = process.argv.includes('--reset'), lan = process.argv.includes('--lan');
if (lan && mode !== 'start') throw new Error('--lan ใช้กับ dev ไม่ได้ เพราะโหมด dev เข้าเป็นใครก็ได้โดยไม่ใส่รหัส ใช้ npm run share');
const port = process.env.PORT ?? '3000';
const db = process.env.LOCAL_DB_NAME ?? 'shift_dev';
if (!/^shift_[a-z]+$/.test(db)) throw new Error('LOCAL_DB_NAME ต้องขึ้นต้นด้วย shift_');

if (!existsSync('.env.local') || !readFileSync('.env.local', 'utf8').includes('VAPID_PUBLIC_KEY')) {
  const k = webpush.generateVAPIDKeys();
  appendFileSync('.env.local', `# สร้างอัตโนมัติสำหรับเครื่องนี้ ห้ามนำไปใช้กับระบบจริง\nVAPID_PUBLIC_KEY=${k.publicKey}\nVAPID_PRIVATE_KEY=${k.privateKey}\nCRON_SECRET=${randomBytes(24).toString('base64url')}\n`, { mode: 0o600 });
}

const secrets = lan ? readFileSync('.env.local', 'utf8') : '';
const headSecret = secrets.match(/^DEMO_HEAD_SECRET=(\d{6})$/m)?.[1], nursePassword = secrets.match(/^DEMO_NURSE_PASSWORD=(\S+)$/m)?.[1];
if (lan && !headSecret) throw new Error('ใส่ DEMO_HEAD_SECRET=<ตัวเลข 6 หลัก> ใน .env.local ก่อน เพื่อให้บัญชีหัวหน้าหอไม่ใช้รหัสทดลองร่วมกับคนอื่น');

const stop = await startLocalDb();
await ensureDatabase(db, reset);
await migrate(localUrl(db));
if (await seed(localUrl(db))) console.log('ใส่ข้อมูลจำลองแล้ว');
await fixDemo(localUrl(db));
if (headSecret && await setHeadSecret(localUrl(db), headSecret)) console.log('ตั้งรหัสผ่านและ PIN ของหัวหน้าหอตาม .env.local แล้ว');
if (nursePassword && await setNursePassword(localUrl(db), nursePassword, DEMO_PASSWORD)) console.log('ตั้งรหัสผ่านของพยาบาลจำลองตาม .env.local แล้ว');

const address = Object.values(networkInterfaces()).flat().find((x) => x?.family === 'IPv4' && !x.internal)?.address;
if (lan && !address) throw new Error('ไม่พบเครือข่าย ต่อ Wi-Fi ก่อน');
// ชื่อ .local ไม่เปลี่ยนตามเครือข่าย แต่บางเครื่อง (Android รุ่นเก่า) หาไม่เจอ จึงบอกทั้งสองแบบ
const local = lan ? execSync('scutil --get LocalHostName', { encoding: 'utf8' }).trim() : '';
if (lan) console.log(`\nเครื่องอื่นใน Wi-Fi เดียวกันเปิด: http://${address}:${port}\nหรือ http://${local}.local:${port} (ใช้ได้แม้ IP เปลี่ยน)\nถ้าย้ายเครือข่ายหรือเครื่องหลับ ให้ปิดแล้วรันใหม่\n`);

// ถ้าไม่ใช่ --lan เปิดเฉพาะเครื่องนี้ ฐานข้อมูลไม่เปิดออกไปทุกกรณี
const child = spawn('node_modules/.bin/next', [mode, '-p', port, '-H', lan ? '0.0.0.0' : '127.0.0.1'], {
  stdio: 'inherit', env: { ...process.env, DATABASE_URL: localUrl(db), DEMO_MODE: lan ? '' : '1', ...(lan ? { APP_URL: `http://${address}:${port}` } : {}) },
});
let closing = false;
const close = async () => { if (closing) return; closing = true; child.kill('SIGTERM'); await stop?.().catch(() => {}); process.exit(0); };
process.on('SIGINT', close); process.on('SIGTERM', close);
child.on('exit', close);
