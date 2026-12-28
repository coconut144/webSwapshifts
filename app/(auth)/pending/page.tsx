import { redirect } from 'next/navigation';
import { Logout } from '@/components/logout';
import { getUser } from '@/lib/auth';
export const metadata = { title: 'รอยืนยัน' };
export default async function Pending() {
  const u = await getUser();
  if (!u) redirect('/login');
  if (u.status === 'active') redirect('/');
  return <div className="auth"><div className="card stack"><h1>รอหัวหน้าหอยืนยัน</h1><p>ส่งคำขอเข้า{u.ward_name}ในชื่อ {u.full_name} แล้ว เมื่อหัวหน้าหอยืนยันจะใช้งานได้ทันที</p><a className="btn primary" href="/pending">ตรวจอีกครั้ง</a><Logout /></div></div>;
}
