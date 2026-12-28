import Link from 'next/link';
import { ActionButton } from '@/components/dialogs';
import { ScanForm } from '@/components/scan-form';
import { requireUser } from '@/lib/auth';
import { asUser } from '@/lib/db';
import { addMonths, mLong, money, parseMonth, today } from '@/lib/format';
import { EMPLOYMENT, PAY } from '@/lib/labels';
import { sumPay } from '@/lib/sheets';

export const metadata = { title: 'สรุปเบิก' };
export default async function Payroll({ searchParams }: { searchParams: Promise<{ month?: string }> }) {
  const u = await requireUser('ward_head', 'finance'), m = (await searchParams).month, now = today().slice(0, 7), head = u.roles.includes('ward_head');
  const { rows, month, open, locked, ready, onLeave, ended } = await asUser(u.id, async (q) => {
    // เดือนที่มีเวรแล้วแต่ยังไม่ล็อก ไม่รวมเดือนข้างหน้า
    const open = (await q(`select distinct to_char(app.month_of(e.duty_date), 'YYYY-MM') m from app.roster_entries e where e.ward_id = $1 and e.is_active and e.duty_date <= app.today()
      and not exists (select 1 from app.roster_months r where r.ward_id = e.ward_id and r.month = app.month_of(e.duty_date) and r.locked_at is not null) order by 1 desc`, [u.ward_id])).map((x) => x.m as string);
    const month = m ? parseMonth(m) : open[0] ?? now, first = month + '-01';
    const [c] = await q(`select count(*) filter (where e.duty_status = 'scheduled' and upper(e.period) <= now())::int ready, coalesce(max(upper(e.period)) <= now(), false) ended,
      count(*) filter (where e.duty_status = 'scheduled' and upper(e.period) <= now() and exists (select 1 from app.leave_records l where l.user_id = e.user_id and e.duty_date between l.starts_on and l.ends_on))::int lv
      from app.roster_entries e where e.ward_id = $1 and e.is_active and app.month_of(e.duty_date) = $2`, [u.ward_id, first]);
    return { month, open, ready: c.ready as number, onLeave: c.lv as number, ended: c.ended as boolean,
      locked: !!(await q('select 1 from app.roster_months where ward_id = $1 and month = $2 and locked_at is not null', [u.ward_id, first])).length,
      rows: sumPay(await q('select * from app.ward_pay_lines($1, $2)', [u.ward_id, first]), await q('select id, employee_no, full_name, employment_type, funding_source, position from app.users where ward_id = $1 order by employment_type, employee_no', [u.ward_id])) };
  });
  const cats = ['day', 'evening', 'night', 'incharge', 'holiday', 'ot'].filter((c, i) => i < 4 || rows.some((r) => r.by[c]));
  const groups = Object.keys(EMPLOYMENT).map((e) => [e, rows.filter((r) => r.employment_type === e)] as const).filter(([, r]) => r.length);
  const sum = (k: 'total' | 'estimate', list = rows) => list.reduce((a, r) => a + r[k], 0), waiting = rows.reduce((a, r) => a + r.scheduled, 0);
  const state = locked ? ['ok', 'ล็อกแล้ว พร้อมเบิก'] : ended ? ['warn', 'จบเดือนแล้ว รอยืนยัน'] : ['go', 'กำลังเดิน'];
  return <main className="wide stack">
    <div className="row between wrap"><h1 className="row wrap" style={{ gap: '4px 10px' }}>สรุปเบิก {mLong(month)} {rows.length > 0 && <span className={`pill ${state[0]}`}>{state[1]}</span>}</h1><div className="row noprint" style={{ gap: 6 }}><Link className="btn sm" href={`/ward/payroll?month=${addMonths(month, -1)}`} aria-label="เดือนก่อน">‹</Link><Link className="btn sm" href={`/ward/payroll?month=${addMonths(month, 1)}`} aria-label="เดือนถัดไป">›</Link>{locked && <a className="btn sm primary" href={`/api/ward/exports/payroll.csv?month=${month}`}>ส่งออก CSV</a>}</div></div>
    <p className="small noprint"><a href={`/ward/summary?month=${month}`}>ดูจำนวนเวรต่อคนเดือนนี้</a></p>
    {open.filter((x) => x !== month).length > 0 && <p className="small muted noprint">เดือนอื่นที่ยังไม่ล็อก: {open.filter((x) => x !== month).map((x, i) => <span key={x}>{i > 0 && ', '}<Link href={`/ward/payroll?month=${x}`}>{mLong(x)}</Link></span>)}</p>}
    {rows.length > 0 && <section className="card stack">
      <div className="kpis money"><div><b>{money(sum('total'))}</b><span className="small muted">ยืนยันแล้ว (บาท)</span></div>{!locked && <div><b>{money(sum('estimate'))}</b><span className="small muted">ประมาณการทั้งเดือน (บาท)</span></div>}{!locked && <div><b>{waiting}</b><span className="small muted">เวรที่ยังไม่ยืนยัน</span></div>}</div>
      {!locked && ready > 0 && (head ? <><div className="row wrap noprint"><ActionButton tone="primary" pin label={`ยืนยัน ${ready - onLeave} เวรที่จบแล้ว`} disabled={ready === onLeave} title="ยืนยันว่าขึ้นเวรตามตาราง" path="ward/confirm" body={{ month }} done="ยืนยันแล้ว"><p>นับว่าขึ้นเวรจริงทุกเวรที่จบแล้ว ยกเว้นคนที่ทำเครื่องหมายไม่มา{onLeave > 0 && ` และ ${onLeave} เวรที่ตรงกับวันลา`} ถ้ามีคนไม่มา บันทึกใน<Link href={`/ward?month=${month}`}>ตารางเวร</Link>ก่อน</p><p className="small muted">แก้ทีละเวรภายหลังได้จนกว่าจะล็อกเดือน</p></ActionButton></div><ScanForm month={month} /></>
        : <p className="note">หัวหน้าหอยังไม่ยืนยัน {ready} เวรที่จบแล้ว</p>)}
      {!locked && onLeave > 0 && <p className="note warn">มี {onLeave} เวรที่ตรงกับวันลา ต้องระบุใน<Link href={`/ward?month=${month}`}>ตารางเวร</Link>ว่ามาหรือไม่มา</p>}
      {!locked && ended && ready === 0 && head && <p className="note ok">ยืนยันครบแล้ว <Link href={`/ward?month=${month}`}>ไปล็อกเดือนในตารางเวร</Link> เพื่อส่งออกไฟล์เบิก</p>}
    </section>}
    {rows.some((r) => r.missing) && <p className="note bad">บางประเภทการจ้างยังไม่ตั้งอัตรา ยอดรวมจึงยังไม่ครบ</p>}
    {groups.length === 0 ? <div className="card empty"><b>เดือนนี้ไม่มีเวร</b></div> : groups.map(([e, list]) => <section key={e} className="card stack"><h2>{EMPLOYMENT[e]}</h2><div className="scroll"><table className="tbl"><thead><tr><th>ชื่อ-สกุล</th><th className="r">ยืนยันแล้ว</th>{!locked && <th className="r">ประมาณการ</th>}{!locked && <th className="r">รอยืนยัน</th>}{cats.map((c) => <th key={c} className="r">{PAY[c]}</th>)}<th className="r">ไม่มา</th><th className="r">ชั่วโมง</th></tr></thead>
      <tbody>{list.map((r) => <tr key={r.user_id}><td>{r.full_name}</td><td className="r">{r.missing ? 'ยังไม่ตั้งอัตรา' : money(r.total)}</td>{!locked && <td className="r muted">{money(r.estimate)}</td>}{!locked && <td className="r">{r.scheduled || ''}</td>}{cats.map((c) => <td key={c} className="r">{r.by[c]?.n ?? ''}</td>)}<td className="r">{r.absent || ''}</td><td className="r">{r.hours}</td></tr>)}</tbody>
      <tfoot><tr><td>รวม</td><td className="r">{money(sum('total', list))}</td>{!locked && <td className="r">{money(sum('estimate', list))}</td>}<td colSpan={cats.length + (locked ? 2 : 3)} /></tr></tfoot></table></div></section>)}
    <p className="small muted">จำนวนเวรและชั่วโมงนับเฉพาะที่ยืนยันว่าขึ้นจริง ส่วนเพิ่มวันหยุดและ OT คิดเมื่อหัวหน้าหอใส่อัตราไว้เท่านั้น ตรวจกับระเบียบของโรงพยาบาลก่อนใช้เบิก</p></main>;
}
