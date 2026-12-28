'use client';
import Link from 'next/link';
import { useState } from 'react';
import { api } from '@/lib/client';
import { dShort } from '@/lib/format';
import { LEVEL, RULE } from '@/lib/labels';

type Hit = { name: string | null; duty_date: string; code: string; level: string; message: string; seq: string | null };
type Result = { ok: boolean; committed?: boolean; changed?: number; people: number; missing: string[]; issues: { row: number | null; name: string; message: string }[]; rules?: Hit[]; blocks?: number; overrides?: number };
export function ImportForm({ month: initial, months }: { month: string; months: { m: string; label: string }[] }) {
  const [month, setMonth] = useState(initial), [file, setFile] = useState<File | null>(null), [r, setR] = useState<Result | null>(null), [busy, setBusy] = useState(false), [error, setError] = useState(''), [reason, setReason] = useState('');
  const send = async (f: File, commit: boolean, m = month) => {
    setBusy(true); setError(''); if (!commit) setR(null);
    const b = new FormData(); b.set('file', f); b.set('month', m); if (commit) { b.set('commit', '1'); b.set('reason', reason); }
    try { setR(await api('ward/roster/import', b)); } catch (e: any) { setError(e.message); } finally { setBusy(false); }
  };
  return <section className="card stack">
    <label className="field"><span>เดือน</span><select value={month} onChange={(e) => { setMonth(e.target.value); if (file) send(file, false, e.target.value); }}>{months.map((x) => <option key={x.m} value={x.m}>{x.label}</option>)}</select></label>
    <a className="btn" href={`/api/ward/roster/template.xlsx?month=${month}`}>ดาวน์โหลดไฟล์เปล่าที่มีรายชื่อแล้ว</a>
    <label className="field"><span>ไฟล์ตารางเวร</span><input type="file" accept=".xlsx,.csv" onChange={(e) => { const f = e.target.files?.[0] ?? null; setFile(f); setR(null); if (f) send(f, false); }} /></label>
    {busy && <p className="muted" role="status">กำลังตรวจไฟล์…</p>}{error && <p role="alert" className="note bad">{error}</p>}
    {r && !r.ok && <div className="stack"><p className="note bad">ยังไม่ได้บันทึก พบ {r.issues.length} จุดที่ต้องแก้ในไฟล์</p><div className="scroll"><table className="tbl"><thead><tr><th>แถว</th><th>ใคร</th><th>ปัญหา</th></tr></thead><tbody>{r.issues.slice(0, 100).map((i, n) => <tr key={n}><td>{i.row ?? '–'}</td><td>{i.name || '–'}</td><td style={{ whiteSpace: 'normal' }}>{i.message}</td></tr>)}</tbody></table></div></div>}
    {r?.ok && !r.committed && <div className="stack"><p className="note ok">ไฟล์ใช้ได้ {r.people} คน จะเปลี่ยน {r.changed} ช่อง</p>{r.missing.length > 0 && <p className="note warn">ไม่มีในไฟล์ {r.missing.length} คน ตารางเดิมจะคงไว้: {r.missing.join(', ')}</p>}
      {!!r.rules?.length && <RuleTable hits={r.rules} />}
      {!!r.blocks && <p className="note bad">มี {r.blocks} จุดที่ผิดกฎระดับห้าม แก้ในไฟล์แล้วอัปโหลดใหม่</p>}
      {!r.blocks && !!r.overrides && <label className="field"><span>เหตุผลที่บันทึกตารางนี้ทั้งที่มี {r.overrides} จุดต้องมีเหตุผล</span><textarea rows={2} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} /><small>อย่างน้อย 10 ตัวอักษร เก็บไว้ในประวัติของหอ</small></label>}
      <button className="btn primary" disabled={busy || r.changed === 0 || !!r.blocks || (!!r.overrides && reason.trim().length < 10)} onClick={() => file && send(file, true)}>{r.changed === 0 ? 'ตรงกับตารางเดิมแล้ว' : 'บันทึกตารางนี้'}</button></div>}
    {r?.committed && <p className="note ok">บันทึกแล้ว เปลี่ยน {r.changed} ช่อง <Link href={`/ward?month=${month}`}>เปิดตารางเวร</Link></p>}
  </section>;
}

function RuleTable({ hits }: { hits: Hit[] }) {
  return <div className="stack-s"><h3>ตรวจกฎทั้งเดือน พบ {hits.length} จุด</h3><div className="scroll"><table className="tbl"><thead><tr><th>ระดับ</th><th>ใคร</th><th>วันที่</th><th>ลำดับ</th><th>กฎ</th></tr></thead><tbody>
    {hits.slice(0, 200).map((h, i) => <tr key={i}><td className={h.level === 'block' ? 'b' : ''} style={{ color: h.level === 'block' ? 'var(--bad)' : 'var(--warn)' }}>{LEVEL[h.level]}</td><td>{h.name ?? 'ทั้งผลัด'}</td><td>{dShort(h.duty_date)}</td><td>{h.seq ?? ''}</td><td style={{ whiteSpace: 'normal' }}>{h.code} {h.message}</td></tr>)}</tbody></table></div></div>;
}
