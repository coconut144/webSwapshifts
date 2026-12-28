'use client';
import { useState } from 'react';
import { api } from '@/lib/client';

export function LoginForm() {
  const [error, setError] = useState(''), [busy, setBusy] = useState(false);
  return (
    <form className="stack" onSubmit={async (e) => {
      e.preventDefault(); const f = new FormData(e.currentTarget); setBusy(true); setError('');
      try { await api('auth/login', { employeeNo: f.get('no'), password: f.get('pw'), shared: f.get('shared') === 'on' }); location.href = '/'; }
      catch (x: any) { setError(x.message); setBusy(false); }
    }}>
      <label className="field"><span>รหัสพนักงาน</span><input name="no" autoComplete="username" required /></label>
      <label className="field"><span>รหัสผ่าน</span><input name="pw" type="password" autoComplete="current-password" required /></label>
      <label className="check"><input type="checkbox" name="shared" /><span>เครื่องส่วนกลางของหอ<br /><span className="small muted">ออกจากระบบเองเมื่อไม่ใช้ 10 นาที</span></span></label>
      {error && <p role="alert" className="note bad">{error}</p>}
      <button className="btn primary" disabled={busy}>{busy ? 'กำลังเข้าสู่ระบบ…' : 'เข้าสู่ระบบ'}</button>
    </form>
  );
}

export function DemoLogin({ people }: { people: { id: string; name: string; role: string }[] }) {
  return <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>{people.map((p) => (
    <button key={p.id} className="btn" style={{ display: 'grid', gap: 0 }} onClick={async () => { await api('auth/demo', { userId: p.id }); location.href = '/'; }}>
      <span className="b">{p.name}</span><span className="small muted">{p.role}</span></button>))}</div>;
}
