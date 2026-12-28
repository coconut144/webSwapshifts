'use client';
import Link from 'next/link';
import { api, useAction } from '@/lib/client';
import { SCOPE } from '@/lib/labels';

export function NoticeLink({ id, href, unread, children }: { id: string; href: string; unread: boolean; children: React.ReactNode }) {
  return <Link href={href} onClick={() => { if (unread) api('me/notifications/read', { id }).catch(() => {}); }}>{children}</Link>;
}
export function ReadAll() {
  const { run, busy } = useAction();
  return <button className="btn sm" disabled={busy} onClick={() => run('me/notifications/read')}>อ่านทั้งหมดแล้ว</button>;
}
export function NotifyScope({ value }: { value: string }) {
  const { run, busy, error } = useAction();
  return <section className="card stack"><div><h2>แจ้งประกาศหาคนแบบไหน</h2><p className="small muted">เรื่องที่เกี่ยวกับเวรของคุณเอง เช่น มีคนรับหรือผลอนุมัติ แจ้งเสมอ</p></div>
    <div className="opts" role="group">{Object.entries(SCOPE).map(([k, l]) => <button key={k} className="opt" disabled={busy} aria-pressed={value === k} onClick={() => run('me/notify-scope', { scope: k })}>{l}</button>)}</div>{error && <p role="alert" className="note bad">{error}</p>}</section>;
}
