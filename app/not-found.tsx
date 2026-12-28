import Link from 'next/link';
export default function NotFound() {
  return <div className="auth"><div className="card stack"><h1>ไม่พบหน้านี้</h1><p>รายการอาจถูกลบ หรืออยู่คนละหอกับคุณ</p><Link className="btn primary" href="/">กลับหน้าแรก</Link></div></div>;
}
