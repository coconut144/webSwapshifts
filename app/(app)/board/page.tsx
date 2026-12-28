import Link from 'next/link';
import { redirect } from 'next/navigation';
import { after } from 'next/server';
import { asSystem } from '@/lib/db';
import { Chip, Empty } from '@/components/ui';
import { requireUser } from '@/lib/auth';
import { asUser } from '@/lib/db';
import { dShort, range, until, WD, weekday } from '@/lib/format';
import { kindLabel } from '@/lib/labels';
import { listingsForMe } from '@/lib/board';

export const metadata = { title: 'กระดานเวร' };
const FILTERS = [['', 'ทั้งหมด'], ['urgent', 'ด่วน'], ['cover', 'หาคนแทน'], ['swap', 'ขอแลก']] as const;

export default async function Board({ searchParams }: { searchParams: Promise<{ f?: string }> }) {
  const u = await requireUser(), f = (await searchParams).f ?? '', head = u.roles.includes('ward_head');
  if (!u.takes_shifts && !head) redirect('/');
  const { rows, items: all, canTake } = await asUser(u.id, (q) => listingsForMe(q, u));
  const items = all.filter((r: any) => (f === 'ok' /* ลิงก์จากสรุปแจ้งเตือนรายวัน */ ? r.can : f === 'urgent' ? r.is_urgent : f === 'cover' || f === 'swap' ? r.kind === f : true));
  if (Math.random() < 0.1) after(() => Promise.all(rows.filter((r) => r.issues).slice(0, 10).map((r) => asSystem((q) => q('select app._log_eval($1, $2, $3, $4)', ['board', r.id, u.id, JSON.stringify(r.issues)])))).catch(() => {}));
  const shown = items.filter((r) => r.shown), rest = items.filter((r) => !r.shown);
  const Card = ({ r }: { r: any }) => (
    <Link href={`/listing/${r.id}`} className="ticket">
      <Chip code={r.code} tone={r.tone} incharge={r.is_incharge} size="lg" />
      <div><p className="row wrap" style={{ gap: '2px 8px' }}><span className="date">{WD[weekday(r.duty_date)]} {dShort(r.duty_date)}</span>{r.is_urgent && <span className="pill bad">ด่วน {until(r.starts_at)}</span>}{r.is_incharge && <span className="pill">หัวหน้าเวร</span>}</p>
        <p className="muted small">{kindLabel(r, head)} · {r.poster_nick ?? r.poster_name} · <span className="num">{range(r.e_start, r.e_end)}</span></p>
        {r.kind === 'swap' && <p className="muted small">แลกกับ {r.wanted_dates ? r.wanted_dates.slice(0, 5).map(dShort).join(', ') + (r.wanted_dates.length > 5 ? ` และอีก ${r.wanted_dates.length - 5} วัน` : '') : 'วันไหนก็ได้'}</p>}</div>
      <p className={`foot ${r.can ? '' : 'muted'}`} style={{ color: r.color }}>{r.line}</p>
    </Link>);
  return (
    <main className="stack">
      <h1>กระดานเวร</h1>
      {head && !canTake && <p className="note">คุณเป็นผู้อนุมัติของหอนี้ จึงดูได้แต่รับเวรไม่ได้</p>}
      <nav className="seg" aria-label="ตัวกรอง">{FILTERS.map(([k, l]) => <Link key={k} href={k ? `/board?f=${k}` : '/board'} aria-current={f === k ? 'true' : undefined}>{l}</Link>)}</nav>
      {items.length === 0 ? <Empty title={f ? 'ไม่มีประกาศตามตัวกรองนี้' : 'ตอนนี้ไม่มีใครหาคนแทน'}>{u.takes_shifts && <p>ถ้าคุณต้องการขายหรือแลกเวร เริ่มจากแตะเวรใน <Link href="/">เวรของฉัน</Link></p>}</Empty>
        : shown.length === 0 && <p className="muted">ตอนนี้ยังไม่มีเวรที่คุณรับได้</p>}
      {shown.length > 0 && <div className="tickets">{shown.map((r) => <Card key={r.id} r={r} />)}</div>}
      {rest.length > 0 && <details className="fold"><summary>เวรที่คุณรับไม่ได้ {rest.length} รายการ</summary><div className="tickets">{rest.map((r) => <Card key={r.id} r={r} />)}</div></details>}
    </main>
  );
}
