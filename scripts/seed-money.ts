// ปรับข้อมูลจำลองที่มีอยู่แล้วโดยไม่ต้องล้าง และตั้งรหัสของบัญชีทดลองสำหรับ npm run share
import { Client } from 'pg';
import { hashSecret, verifySecret } from '../lib/crypto.ts';

/** ฐานข้อมูลจำลองที่สร้างก่อนมีการแยกคนที่ไม่ขึ้นเวร: แก้ให้ตรงกับชุดปัจจุบัน เรียกซ้ำได้ */
export async function fixDemo(url: string) {
  const c = new Client({ connectionString: url });
  await c.connect();
  try {
    const demo = `hospital_id = (select id from app.hospitals where code = 'DEMO')`;
    await c.query(`update app.users set full_name = 'ธนพร วงศ์ไทย' where ${demo} and full_name = 'ธนพร ยังไม่สมัคร'`);
    await c.query(`update app.users u set takes_shifts = false where ${demo} and takes_shifts and exists (select 1 from app.user_roles r where r.user_id = u.id and r.role = 'finance')
      and not exists (select 1 from app.roster_entries e where e.user_id = u.id)`);
  } finally { await c.end(); }
}

/** หัวหน้าหอของหอจำลองใช้รหัสของตัวเอง ไม่ใช้รหัสทดลองร่วม เปลี่ยนแล้วเครื่องที่ค้างอยู่ต้องเข้าใหม่ */
export async function setHeadSecret(url: string, secret: string) {
  const c = new Client({ connectionString: url });
  await c.connect();
  try {
    let changed = false;
    const { rows } = await c.query(`select k.user_id, k.password_hash, k.pin_hash from app.user_credentials k join app.user_roles r on r.user_id = k.user_id and r.role = 'ward_head' and r.valid_to is null
      join app.wards w on w.id = r.ward_id join app.hospitals h on h.id = w.hospital_id where h.code = 'DEMO' and w.code = 'MEDM'`);
    for (const k of rows) {
      if (await verifySecret(secret, k.password_hash) && await verifySecret(secret, k.pin_hash)) continue;
      await c.query('update app.user_credentials set password_hash = $2, pin_hash = $3, failed_logins = 0, login_locked_until = null, failed_pins = 0, pin_locked_until = null, updated_at = now() where user_id = $1',
        [k.user_id, await hashSecret(secret), await hashSecret(secret)]);
      await c.query('delete from app.sessions where user_id = $1', [k.user_id]);
      changed = true;
    }
    return changed;
  } finally { await c.end(); }
}

/** พยาบาลจำลองในหอทดลอง (ไม่รวมหัวหน้าหอ การเงิน และคนที่สมัครเอง) ใช้รหัสผ่านที่ตั้งเอง PIN คงเดิม
 *  from = เปลี่ยนเฉพาะบัญชีที่ยังใช้รหัสนี้ เพื่อไม่ทับคนที่เปลี่ยนรหัสของตัวเองแล้ว */
export async function setNursePassword(url: string, password: string, from?: string) {
  const c = new Client({ connectionString: url });
  await c.connect();
  try {
    let n = 0;
    const { rows } = await c.query(`select k.user_id, k.password_hash from app.user_credentials k join app.users u on u.id = k.user_id join app.wards w on w.id = u.ward_id join app.hospitals h on h.id = w.hospital_id
      where h.code = 'DEMO' and w.code = 'MEDM' and u.takes_shifts and u.employee_no between '1002' and '1021' and length(u.employee_no) = 4 and not app._is_head(u.id, u.ward_id)`);
    for (const k of rows) {
      if (from !== undefined && !(await verifySecret(from, k.password_hash))) continue;
      await c.query('update app.user_credentials set password_hash = $2, failed_logins = 0, login_locked_until = null, updated_at = now() where user_id = $1', [k.user_id, await hashSecret(password)]);
      n++;
    }
    return n;
  } finally { await c.end(); }
}
