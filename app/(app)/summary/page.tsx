import Link from 'next/link';
import { redirect } from 'next/navigation';
import { requireUser } from '@/lib/auth';
import { asUser } from '@/lib/db';
import { addMonths, mLong, money, parseMonth } from '@/lib/format';
import { PAY } from '@/lib/labels';
import { sumPay } from '@/lib/sheets';

export const metadata = { title: 'สรุปของฉัน' };
export default async function Summary({ searchParams }: { searchParams: Promise<{ month?: string }> }) {
  const u = await requireUser(), month = parseMonth((await searchParams).month);
  if (!u.takes_shifts) redirect('/');
  const { row, locked } = await asUser(u.id, async (q) => ({
    row: sumPay(await q('select * from app.my_pay_lines($1)', [month + '-01']), [{ id: u.id }], true)[0],
    locked: !!(await q('select 1 from app.roster_months where ward_id = $1 and month = $2 and locked_at is not null', [u.ward_id, month + '-01'])).length,
  }));
  return (
    <main className="stack">
      <div className="row between"><h1>{mLong(month)}</h1><div className="row" style={{ gap: 6 }}><Link className="btn sm" href={`/summary?month=${addMonths(month, -1)}`} aria-label="เดือนก่อน">‹</Link><Link className="btn sm" href={`/summary?month=${addMonths(month, 1)}`} aria-label="เดือนถัดไป">›</Link></div></div>
      {!row ? <div className="card empty"><b>เดือนนี้ยังไม่มีเวรของคุณ</b></div> : <>
        <section className="card kpis"><div><b>{row.worked + row.scheduled}</b><span className="small muted">เวร</span></div><div><b>{row.hours}</b><span className="small muted">ชั่วโมง</span></div><div><b>{row.holidays}</b><span className="small muted">เวรวันหยุด</span></div>{row.absent > 0 && <div><b>{row.absent}</b><span className="small muted">ไม่ได้ขึ้น</span></div>}</section>
        <section className="card stack"><h2>{locked ? 'ค่าตอบแทนที่ส่งเบิก' : 'ประมาณการค่าตอบแทน'}</h2>
          <div className="scroll"><table className="tbl"><thead><tr><th>ประเภท</th><th className="r">จำนวน</th><th className="r">บาท</th></tr></thead><tbody>{['day', 'evening', 'night', 'incharge', 'holiday', 'ot'].filter((k) => row.by[k]).map((k) => <tr key={k}><td>{PAY[k]}</td><td className="r">{row.by[k].n}</td><td className="r">{row.by[k].missing ? 'ยังไม่ตั้งอัตรา' : money(row.by[k].amount)}</td></tr>)}</tbody>
            <tfoot><tr><td>รวม</td><td /><td className="r">{money(row.total)}</td></tr></tfoot></table></div>
          <p className="small muted">{locked ? 'นับเฉพาะเวรที่หัวหน้าหอยืนยันว่าขึ้นจริง' : 'รวมเวรที่ยังไม่ถึงหรือยังไม่ยืนยัน ยอดจริงขึ้นกับการยืนยันตอนสิ้นเดือน'} คำนวณจากอัตราที่หัวหน้าหอตั้งไว้{!row.by.holiday && !row.by.ot && ' หอยังไม่ได้ตั้งส่วนเพิ่มวันหยุดหรือ OT สำหรับเดือนนี้'}</p></section></>}
    </main>
  );
}
