import Link from 'next/link';
import { Mark } from '@/components/brand';
import { ClientBoot } from '@/components/client-boot';
import { Nav } from '@/components/nav';
import { Icon } from '@/components/ui';
import { requireUser } from '@/lib/auth';
import { asUser } from '@/lib/db';

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const u = await requireUser();
  const head = u.roles.includes('ward_head'), sched = u.roles.includes('scheduler'), fin = u.roles.includes('finance');
  const [c] = await asUser(u.id, (q) => q(`select
    (select count(*)::int from app.notifications where user_id = $1 and read_at is null) unread,
    (select count(*)::int from app.listings where poster_id = $1 and status = 'matched') sign,
    (select count(*)::int from app.listings where ward_id = $2 and status in ('pending_approval','provisional','cancel_requested') and $1 <> poster_id and $1 <> taker_id) pending`, [u.id, u.ward_id]));
  const ward = { href: '/ward', label: 'ตารางหอ', icon: Icon.grid }, board = { href: '/board', label: 'กระดานเวร', icon: Icon.board, also: ['/listing'] };
  const menu = { href: '/menu', label: 'เมนู', icon: Icon.menu, also: ['/notifications', ...(head ? ['/requests'] : [])] };
  // ไม่เกิน 5 แท็บ เรียงตามงานหลักของแต่ละบทบาท
  const items = head ? [{ href: '/', label: 'หน้าแรก', icon: Icon.cal, also: ['/summary'] }, { href: '/approvals', label: 'อนุมัติ', icon: Icon.check, badge: c.pending }, ward, board, menu]
    : u.takes_shifts ? [{ href: '/', label: 'เวรของฉัน', icon: Icon.cal, also: ['/summary'] }, board, { href: '/requests', label: 'รายการ', icon: Icon.list, badge: c.sign }, ...(sched ? [ward] : []), menu]
    : [...(fin ? [{ href: '/ward/payroll', label: 'สรุปเบิก', icon: Icon.list }] : []), { ...ward, exact: true }, menu];
  return (
    <div className="shell">
      <header className="top">
        <Link href="/" className="brand"><Mark /><span className="grow"><b>{u.ward_name}</b><span className="small muted">{u.nickname ?? u.full_name}</span></span></Link>
        <Link href="/notifications" className="iconbtn" aria-label={`แจ้งเตือน ${c.unread} รายการใหม่`}>{Icon.bell}{c.unread > 0 && <span className="badge num">{c.unread > 99 ? '99+' : c.unread}</span>}</Link>
      </header>
      {children}
      <Nav items={items} />
      <ClientBoot shared={u.shared_device} uid={u.id} />
    </div>
  );
}
