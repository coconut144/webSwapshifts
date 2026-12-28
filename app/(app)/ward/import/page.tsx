import { ImportForm } from '@/components/import-form';
import { requireUser } from '@/lib/auth';
import { asUser } from '@/lib/db';
import { addMonths, mLong, parseMonth, today } from '@/lib/format';

export const metadata = { title: 'นำเข้าตารางเวร' };
export default async function Import({ searchParams }: { searchParams: Promise<{ month?: string }> }) {
  const u = await requireUser('ward_head', 'scheduler'), q = (await searchParams).month, now = today().slice(0, 7), month = q ? parseMonth(q) : addMonths(now, 1);
  const codes = await asUser(u.id, (x) => x('select code, name from app.shift_templates where ward_id = $1 and is_active order by sort', [u.ward_id]));
  const months = [...new Set([month, ...[-1, 0, 1, 2, 3].map((n) => addMonths(now, n))])].sort();
  return <main className="stack"><h1>นำเข้าตารางเวร</h1>
    <ImportForm month={month} months={months.map((m) => ({ m, label: mLong(m) }))} />
    <section className="card stack"><h2>รูปแบบไฟล์</h2><p>หนึ่งแถวต่อคน มีคอลัมน์รหัสพนักงาน และคอลัมน์วันที่ 1 ถึงสิ้นเดือน รองรับ .xlsx และ .csv (UTF-8)</p>
      <p>รหัสผลัด: {codes.map((c) => `${c.code} = ${c.name}`).join(', ')} ช่องว่างหรือ OFF = หยุด</p><p>เวรควงเขียนติดกันได้ เช่น <b className="b">ดบ</b> ใส่ดอกจันหลังรหัสถ้าเป็นหัวหน้าเวร เช่น <b className="b">บ*</b></p></section></main>;
}
