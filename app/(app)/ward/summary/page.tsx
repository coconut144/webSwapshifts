import Link from 'next/link';
import { Chip } from '@/components/ui';
import { requireUser } from '@/lib/auth';
import { asUser } from '@/lib/db';
import { addMonths, mLong, parseMonth, today } from '@/lib/format';
import type { Tone } from '@/lib/labels';
import { countShifts } from '@/lib/shift-count';

export const metadata = { title: 'สรุปเวรรายเดือน' };
export default async function ShiftSummary({ searchParams }: { searchParams: Promise<{ month?: string; sort?: string }> }) {
  const u = await requireUser('ward_head', 'scheduler', 'finance'), sp = await searchParams, month = parseMonth(sp.month), byTotal = sp.sort === 'total';
  const c = await asUser(u.id, (q) => countShifts(q, u.ward_id, month));
  const rows = byTotal ? [...c.rows].sort((a, b) => b.total - a.total || a.employee_no.localeCompare(b.employee_no)) : c.rows;
  const sum = (k: 'total' | 'hours' | 'nights' | 'doubles' | 'taken' | 'given' | 'absent') => Math.round(rows.reduce((a, r) => a + r[k], 0) * 10) / 10;
  const totals = rows.map((r) => r.total), avg = totals.length ? Math.round((sum('total') / totals.length) * 10) / 10 : 0;
  const ended = month < today().slice(0, 7), q = (m: string) => `/ward/summary?month=${m}${byTotal ? '&sort=total' : ''}`;
  return (
    <main className="wide stack">
      <div className="row between wrap"><h1>สรุปเวร {mLong(month)}</h1>
        <div className="row wrap noprint" style={{ gap: 6 }}><Link className="btn sm" href={q(addMonths(month, -1))} aria-label="เดือนก่อน">‹</Link>{month !== today().slice(0, 7) && <Link className="btn sm" href="/ward/summary">เดือนนี้</Link>}<Link className="btn sm" href={q(addMonths(month, 1))} aria-label="เดือนถัดไป">›</Link>
          {rows.length > 0 && <a className="btn sm" href={`/api/ward/exports/shift-count.csv?month=${month}`}>ดาวน์โหลด CSV</a>}</div></div>
      {rows.length === 0 ? <div className="card empty"><b>เดือนนี้ยังไม่มีตารางเวร</b></div> : <>
        <div className="kpis"><div><b>{sum('total')}</b><span className="small muted">เวรทั้งหอ</span></div><div><b>{avg}</b><span className="small muted">เฉลี่ยต่อคน</span></div>
          <div><b>{Math.min(...totals)}–{Math.max(...totals)}</b><span className="small muted">น้อยสุด–มากสุด</span></div>{sum('absent') > 0 && <div><b>{sum('absent')}</b><span className="small muted">ไม่มาขึ้นเวร</span></div>}</div>
        <p className="small muted">{ended ? 'นับเวรที่ไม่ได้ทำเครื่องหมายว่าไม่มา' : 'เดือนยังไม่จบ นับรวมเวรที่ยังไม่ถึงตามตาราง'} รวมเวรที่แลกหรือรับแทนมาแล้ว ไม่นับเวรที่ให้คนอื่นไปแล้ว</p>
        <nav className="seg noprint" aria-label="เรียง"><Link href={`/ward/summary?month=${month}`} aria-current={!byTotal ? 'true' : undefined}>เรียงตามรายชื่อ</Link><Link href={`/ward/summary?month=${month}&sort=total`} aria-current={byTotal ? 'true' : undefined}>เรียงตามจำนวนเวร</Link></nav>
        <div className="scroll"><table className="tbl"><thead><tr><th>ชื่อ</th><th className="r">รวม</th>{c.templates.map((t) => <th key={t.code} className="r"><Chip code={t.code} tone={t.tone as Tone} size="xs" /></th>)}
          <th className="r">ชม.</th><th className="r">ดึก</th><th className="r">ควง</th><th className="r">รับแทนมา</th><th className="r">ให้คนอื่น</th><th className="r">ไม่มา</th></tr></thead>
          <tbody>{rows.map((r) => <tr key={r.user_id}><td>{r.name}{r.position !== 'RN' && <span className="muted small"> {r.position}</span>}</td><td className="r b">{r.total}</td>{c.templates.map((t) => <td key={t.code} className="r">{r.by[t.code] || ''}</td>)}
            <td className="r">{r.hours}</td><td className="r">{r.nights || ''}</td><td className="r">{r.doubles || ''}</td><td className="r">{r.taken || ''}</td><td className="r">{r.given || ''}</td><td className="r" style={r.absent ? { color: 'var(--bad)' } : undefined}>{r.absent || ''}</td></tr>)}</tbody>
          <tfoot><tr><td>รวม {rows.length} คน</td><td className="r">{sum('total')}</td>{c.templates.map((t) => <td key={t.code} className="r">{rows.reduce((a, r) => a + (r.by[t.code] ?? 0), 0)}</td>)}
            <td className="r">{sum('hours')}</td><td className="r">{sum('nights')}</td><td className="r">{sum('doubles')}</td><td className="r">{sum('taken')}</td><td className="r">{sum('given')}</td><td className="r">{sum('absent')}</td></tr></tfoot></table></div>
        <p className="small muted noprint">ดูทีละวันได้ที่ <Link href={`/ward?month=${month}&v=month`}>ตารางเวรทั้งเดือน</Link> ยอดเงินอยู่ที่ <Link href={`/ward/payroll?month=${month}`}>สรุปเบิก</Link></p></>}
    </main>
  );
}
