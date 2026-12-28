import Link from 'next/link';
import { RegisterForm } from './form';
export const metadata = { title: 'สมัครใช้งาน' };
export default function Register() {
  return <div className="auth"><div><h1>สมัครใช้งาน</h1><p className="muted">หัวหน้าหอจะยืนยันว่าคุณอยู่ในหอก่อนเริ่มใช้</p></div><div className="card"><RegisterForm /></div><p><Link href="/login">มีบัญชีแล้ว เข้าสู่ระบบ</Link></p></div>;
}
