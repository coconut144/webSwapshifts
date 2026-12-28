import { NoticeLink, NotifyScope, ReadAll } from '@/components/notices';
import { Empty } from '@/components/ui';
import { requireUser } from '@/lib/auth';
import { asUser } from '@/lib/db';
import { addDays, dLong, time, today } from '@/lib/format';
import { STATUS } from '@/lib/labels';

export const metadata = { title: 'แจ้งเตือน' };
const dayOf = (t: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bangkok' }).format(new Date(t));
// ประกาศหาคนที่ปิดไปแล้ว บอกสถานะตอนนี้ตรง ๆ ไม่ชวนให้กดรับ
const CLOSED: Record<string, string> = { matched: 'มีคนรับแล้ว', pending_approval: 'มีคนรับแล้ว', approved: 'มีคนรับแล้ว', provisional: 'มีคนรับแล้ว', cancel_requested: 'มีคนรับแล้ว' };
export default async function Notifications() {
  const u = await requireUser(), head = u.roles.includes('ward_head');
  const rows = await asUser(u.id, (q) => q(`select n.id, n.title, n.body, n.url, n.is_urgent, n.read_at, n.created_at, n.event, l.status, l.starts_at from app.notifications n left join app.listings l on l.id = n.listing_id
    where n.user_id = $1 order by n.created_at desc, n.id limit 100`, [u.id]));
  const days = [...new Set(rows.map((r) => dayOf(r.created_at)))], now = today();
  return <main className="stack-l"><div className="row between"><h1>แจ้งเตือน</h1>{rows.some((r) => !r.read_at) && <ReadAll />}</div>
    {rows.length ? days.map((d) => <section key={d} className="stack"><h2>{d === now ? 'วันนี้' : d === addDays(now, -1) ? 'เมื่อวาน' : dLong(d)}</h2><div className="list">{rows.filter((r) => dayOf(r.created_at) === d).map((r) => {
      const closed = r.event === 'publish' && (r.status !== 'open' || r.starts_at <= new Date());
      return <NoticeLink key={r.id} id={r.id} href={r.url} unread={!r.read_at}><span className={`grow ${closed ? 'muted' : ''}`}><span className={r.read_at ? '' : 'b'}>{r.title}</span><span className="small muted" style={{ display: 'block' }}>{!closed && r.body && `${r.body} · `}{time(r.created_at)}</span></span>
        {closed ? <span className="pill off">{CLOSED[r.status] ?? (r.status === 'open' ? 'หมดเวลา' : STATUS[r.status]?.label)}</span> : !r.read_at && <span className={`pill ${r.is_urgent ? 'bad' : 'go'}`}>{r.is_urgent ? 'ด่วน' : 'ใหม่'}</span>}</NoticeLink>;
    })}</div></section>) : <Empty title="ยังไม่มีแจ้งเตือน" />}
    {u.takes_shifts && !head && <NotifyScope value={u.notify_scope} />}</main>;
}
