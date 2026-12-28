'use client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api } from '@/lib/client';
import { dShort, stamp } from '@/lib/format';

type R = { ok: boolean; committed?: boolean; confirmed?: number; matched: number; missing: { name: string; date: string; shift: string; why: string }[]; extra: { name: string; at: string }[]; issues: { row: number | null; name: string; message: string }[] };
/** จับคู่ไฟล์เครื่องสแกนกับตาราง แสดงเฉพาะรายการที่ไม่ตรง */
export function ScanForm({ month }: { month: string }) {
  const [file, setFile] = useState<File | null>(null), [r, setR] = useState<R | null>(null), [busy, setBusy] = useState(false), [error, setError] = useState(''), router = useRouter();
  const send = async (f: File, commit: boolean) => {
    setBusy(true); setError(''); if (!commit) setR(null);
    const b = new FormData(); b.set('file', f); b.set('month', month); if (commit) b.set('commit', '1');
    try { setR(await api('ward/scans', b)); if (commit) router.refresh(); } catch (e: any) { setError(e.message); } finally { setBusy(false); }
  };
  return <details className="noprint fold"><summary>ยืนยันจากไฟล์เครื่องสแกน</summary><div className="stack">
    <label className="field"><span>ไฟล์ .csv หรือ .xlsx</span><input type="file" accept=".xlsx,.csv" onChange={(e) => { const f = e.target.files?.[0] ?? null; setFile(f); setR(null); if (f) send(f, false); }} /><small>ต้องมีคอลัมน์ "รหัสพนักงาน" และ "วันเวลา" หรือแยกเป็น "วันที่" กับ "เวลา" เช่น 20/12/2569 07:52</small></label>
    {busy && <p className="muted" role="status">กำลังจับคู่…</p>}{error && <p role="alert" className="note bad">{error}</p>}
    {r && !r.ok && <p className="note bad">ไม่พบการสแกนของคนในหอนี้{r.issues[0] && ` แถว ${r.issues[0].row}: ${r.issues[0].message}`}</p>}
    {r?.ok && <>{r.committed ? <p className="note ok">ยืนยันแล้ว {r.confirmed} เวร</p> : <><p className="note ok">ตรงกับตาราง {r.matched} เวร</p><button className="btn primary" disabled={busy || !r.matched} onClick={() => file && send(file, true)}>ยืนยัน {r.matched} เวรที่ตรง</button></>}
      {r.missing.length + r.extra.length > 0 && <><h3>รายการที่ไม่ตรง {r.missing.length + r.extra.length}</h3><div className="scroll"><table className="tbl"><thead><tr><th>ใคร</th><th>เมื่อไร</th><th>ปัญหา</th></tr></thead><tbody>
        {r.missing.slice(0, 100).map((x, i) => <tr key={i}><td>{x.name}</td><td>{dShort(x.date)} เวร{x.shift}</td><td>{x.why}</td></tr>)}{r.extra.slice(0, 50).map((x, i) => <tr key={'e' + i}><td>{x.name}</td><td>{stamp(x.at)}</td><td>สแกนแต่ไม่มีเวรช่วงนั้น</td></tr>)}</tbody></table></div></>}
      {r.issues.length > 0 && <p className="note warn">อ่านไม่ออก {r.issues.length} แถว เช่น แถว {r.issues[0].row}: {r.issues[0].message}</p>}</>}
  </div></details>;
}
