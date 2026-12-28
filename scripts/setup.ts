// ตั้งหอแรกบนระบบจริง ต้องมี DATABASE_URL
//   npm run setup -- create --hospital-code H01 --hospital "ชื่อ รพ." --ward-code MED1 --ward "อายุรกรรมชาย" --head-no 1234 --head "ชื่อ สกุล"
//   npm run setup -- activate 1234      หลังหัวหน้าหอสมัครด้วยรหัสเชิญแล้ว
//   npm run setup -- reset 1234         หัวหน้าหอลืมรหัส ให้สมัครใหม่แล้ว activate อีกครั้ง
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { Client } from 'pg';

type Opts = { 'hospital-code': string; hospital: string; 'ward-code': string; ward: string; 'head-no': string; head: string };

export async function createWard(c: Client, o: Opts): Promise<string> {
  await c.query('begin');
  try {
    const one = async (sql: string, v: unknown[]) => (await c.query(sql, v)).rows[0];
    const h = await one('insert into app.hospitals (code, name) values ($1,$2) on conflict (code) do update set name = excluded.name returning id', [o['hospital-code'], o.hospital]);
    const w = await one('insert into app.wards (hospital_id, code, name) values ($1,$2,$3) returning id', [h.id, o['ward-code'], o.ward]);
    await c.query(`insert into app.shift_templates (ward_id, code, name, start_time, end_time, pay_category, sort) values
      ($1,'ช','เช้า','08:00','16:00','day',1), ($1,'บ','บ่าย','16:00','00:00','evening',2), ($1,'ด','ดึก','00:00','08:00','night',3)`, [w.id]);
    const u = await one('insert into app.users (hospital_id, ward_id, employee_no, full_name, is_senior) values ($1,$2,$3,$4,true) returning id', [h.id, w.id, o['head-no'], o.head]);
    await c.query(`insert into app.user_roles (user_id, ward_id, role) values ($1,$2,'ward_head')`, [u.id, w.id]);
    const i = await one(`insert into app.ward_invites values ($1, upper(substr(replace(gen_random_uuid()::text,'-',''),1,8)), now() + interval '7 days') returning code`, [w.id]);
    await c.query('commit');
    return i.code;
  } catch (e) { await c.query('rollback'); throw e; }
}
const headSql = `select u.id from app.users u join app.user_roles r on r.user_id = u.id and r.role = 'ward_head' and r.valid_to is null where u.employee_no = $1`;
export const activateHead = async (c: Client, no: string) => (await c.query(`update app.users set status = 'active' where status = 'pending' and id in (${headSql})`, [no])).rowCount;
export async function resetHead(c: Client, no: string) {
  await c.query(`delete from app.sessions where user_id in (${headSql})`, [no]);
  return (await c.query(`delete from app.user_credentials where user_id in (${headSql})`, [no])).rowCount;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (!process.env.DATABASE_URL) throw new Error('ตั้ง DATABASE_URL ก่อน');
  const s = { type: 'string' } as const;
  const { values, positionals: [cmd, no] } = parseArgs({ allowPositionals: true, options: { 'hospital-code': s, hospital: s, 'ward-code': s, ward: s, 'head-no': s, head: s } });
  const c = new Client({ connectionString: process.env.DATABASE_URL });
  await c.connect();
  try {
    if (cmd === 'create') {
      for (const k of ['hospital-code', 'hospital', 'ward-code', 'ward', 'head-no', 'head'] as const) if (!values[k]) throw new Error(`ขาด --${k}`);
      console.log(`สร้างหอแล้ว ให้หัวหน้าหอสมัครที่ /register ด้วยรหัสเชิญ ${await createWard(c, values as Opts)} (ใช้ได้ 7 วัน)\nจากนั้นรัน: npm run setup -- activate ${values['head-no']}`);
    } else if (cmd === 'activate') console.log((await activateHead(c, no)) ? 'เปิดใช้บัญชีหัวหน้าหอแล้ว' : 'ไม่พบหัวหน้าหอที่รอยืนยันด้วยรหัสนี้');
    else if (cmd === 'reset') console.log((await resetHead(c, no)) ? 'ล้างบัญชีแล้ว ให้สมัครใหม่แล้วรัน activate' : 'ไม่พบบัญชีหัวหน้าหอ');
    else console.log('คำสั่ง: create | activate <รหัสพนักงาน> | reset <รหัสพนักงาน>');
  } finally { await c.end(); }
}
