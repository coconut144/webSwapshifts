import Link from 'next/link';
import { redirect } from 'next/navigation';
import { Mark } from '@/components/brand';
import { demoMode, getUser } from '@/lib/auth';
import { asSystem } from '@/lib/db';
import { ROLE } from '@/lib/labels';
import { DemoLogin, LoginForm } from './form';

export const metadata = { title: 'เข้าสู่ระบบ' };
export default async function Login({ searchParams }: { searchParams: Promise<{ idle?: string }> }) {
  if (await getUser()) redirect('/');
  const demo = demoMode() ? await asSystem((q) => q(`select * from (select u.id, u.employee_no, u.nickname, u.full_name, u.can_be_incharge, u.position, w.name ward,
      (select min(role) from app.user_roles r where r.user_id = u.id) role,
      (select count(*)::int from app.listings l where u.id in (l.poster_id, l.taker_id) and l.status in ('open','matched','pending_approval','cancel_requested')) n
    from app.users u join app.wards w on w.id = u.ward_id where u.status = 'active' and w.code = 'MEDM' and (u.position = 'RN' or exists (select 1 from app.user_roles r where r.user_id = u.id))) x
    order by role = 'ward_head' desc nulls last, role nulls last, n desc, employee_no limit 9`)) : null;
  return (
    <div className="auth">
      <div className="row"><Mark /><h1>แลกเวร</h1></div>
      {(await searchParams).idle && <p className="note warn">ออกจากระบบอัตโนมัติเพราะไม่มีการใช้งาน 10 นาที</p>}
      <div className="card"><LoginForm /></div>
      <p>ยังไม่มีบัญชี? <Link href="/register">สมัครด้วยรหัสเชิญของหอ</Link></p>
      {demo && <section className="card stack"><div><h2>ทดลองใช้ด้วยข้อมูลสมมติ</h2><p className="small muted">เลือกคนที่จะสวมบทบาท PIN คือ 123456 ยกเว้นหัวหน้าหอ ถ้าตั้งรหัสของตัวเองไว้แล้ว ส่วนนี้แสดงเฉพาะฐานข้อมูลในเครื่อง</p></div>
        <DemoLogin people={demo.map((d) => ({ id: d.id, name: d.nickname ?? d.full_name, role: d.role ? ROLE[d.role] : d.can_be_incharge ? 'พยาบาล เป็นหัวหน้าเวรได้' : 'พยาบาล' }))} /></section>}
    </div>
  );
}
