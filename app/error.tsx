'use client';
export default function ErrorPage({ reset }: { reset: () => void }) {
  return <div className="auth"><div className="card stack"><h1>เปิดหน้านี้ไม่สำเร็จ</h1><p>ข้อมูลของคุณไม่ได้เปลี่ยนแปลง ลองอีกครั้งได้เลย</p><button className="btn primary" onClick={reset}>ลองใหม่</button></div></div>;
}
