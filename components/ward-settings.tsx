'use client';
import { useState } from 'react';
import { useAction } from '@/lib/client';
import { EMPLOYMENT, LEVEL, PAY, SHIFT_RULES } from '@/lib/labels';

function Save({ busy, error, saved, label = 'บันทึก' }: { busy: boolean; error: string | null; saved: boolean; label?: string }) {
  return <>{error && <p role="alert" className="note bad">{error}</p>}{saved && !error && <p role="status" className="note ok">บันทึกแล้ว</p>}<button className="btn primary" disabled={busy}>{label}</button></>;
}

const N = ({ name, label, hint, v, opt }: { name: string; label: string; hint?: string; v: number | null; opt?: boolean }) => <label className="field"><span>{label}</span><input type="number" name={name} defaultValue={v ?? ''} required={!opt} min={0} inputMode="numeric" />{hint && <small>{hint}</small>}</label>;

type Ward = { min_notice_hours: number; sign_timeout_hours: number; provisional_days: number; night_rule: string; blocked_employment_types: string[]; allow_head_take: boolean; ot_after_shifts: number | null; national_level: string };
export function WardForm({ w }: { w: Ward }) {
  const { run, busy, error } = useAction(), [saved, setSaved] = useState(false);
  return <form className="stack" style={{ gap: 28 }} onChange={() => setSaved(false)} onSubmit={(e) => { e.preventDefault(); const f = new FormData(e.currentTarget); run('ward/settings', { ...Object.fromEntries(f), allow_head_take: f.has('allow_head_take'), blocked_employment_types: f.getAll('blocked') }, { done: () => setSaved(true) }); }}>
    <fieldset className="plain stack"><legend className="b">เวลาและการอนุมัติ</legend>
      <div className="grid2"><N name="min_notice_hours" label="แจ้งล่วงหน้าปกติ (ชม.)" hint="ใกล้กว่านี้เป็นเวรด่วน" v={w.min_notice_hours} /><N name="sign_timeout_hours" label="ผู้ประกาศต้องลงนามภายใน (ชม.)" hint="เลยแล้วเปิดหาคนใหม่" v={w.sign_timeout_hours} /><N name="provisional_days" label="อนุมัติย้อนหลังภายใน (วัน)" v={w.provisional_days} />
        <label className="field"><span>เกณฑ์ระดับประเทศก่อนวันบังคับใช้</span><select name="national_level" defaultValue={w.national_level}><option value="warn">เตือน</option><option value="override">ต้องมีเหตุผล</option><option value="block">ห้าม</option></select><small>ตั้งแต่วันบังคับใช้เป็น "ห้าม" เสมอ</small></label></div>
      <label className="check"><input type="checkbox" name="allow_head_take" defaultChecked={w.allow_head_take} /><span>ให้หัวหน้าหอรับเวรในหอได้ ต้องมีผู้รักษาการอนุมัติแทน</span></label></fieldset>
    <fieldset className="plain stack group"><legend className="b">การนับเวร</legend>
      <div className="grid2"><N name="ot_after_shifts" label="นับเป็น OT ตั้งแต่เวรที่เกิน" hint="จำนวนเวรต่อเดือน เว้นว่าง = ไม่คิด OT" v={w.ot_after_shifts} opt />
        <label className="field"><span>เวรดึก 00:00 ของวันที่ 5 เขียนในช่อง</span><select name="night_rule" defaultValue={w.night_rule}><option value="same_day">วันที่ 5</option><option value="previous_day">วันที่ 4</option></select><small>เปลี่ยนไม่ได้หลังมีตารางเวรแล้ว</small></label></div>
      <div className="stack-s"><span style={{ fontWeight: 500 }}>ประเภทการจ้างที่รับเวรเพิ่มไม่ได้</span><div className="opts">{Object.entries(EMPLOYMENT).map(([k, v]) => <label key={k} className="opt"><input type="checkbox" className="sr" name="blocked" value={k} defaultChecked={w.blocked_employment_types.includes(k)} />{v}</label>)}</div></div></fieldset>
    <Save busy={busy} error={error} saved={saved} /></form>;
}

type Rule = { rule_code: string; enabled: boolean; severity: string; params: Record<string, number | null> };
/** ตารางกฎลำดับเวรของหอ W-01…W-16 */
export function ShiftRulesForm({ rules }: { rules: Rule[] }) {
  const { run, busy, error } = useAction(), [saved, setSaved] = useState(false);
  const [state, setState] = useState(() => Object.fromEntries(rules.map((r) => [r.rule_code, { ...r, params: { ...r.params } }])));
  const set = (code: string, x: Partial<Rule>) => { setSaved(false); setState((s) => ({ ...s, [code]: { ...s[code], ...x } })); };
  return <form className="stack" onSubmit={(e) => { e.preventDefault(); run('ward/shift-rules', { rules: Object.values(state).map((r) => ({ code: r.rule_code, enabled: r.enabled, severity: r.severity, params: r.params })) }, { done: () => setSaved(true) }); }}>
    <div className="list rules-list">{SHIFT_RULES.map((m) => { const r = state[m.code]; if (!r) return null; return <div key={m.code} className="stack-s">
      <label className="check"><input type="checkbox" checked={r.enabled} disabled={m.fixed} onChange={(e) => set(m.code, { enabled: e.target.checked })} /><span><span className="muted small num">{m.code}</span> {m.label}{m.note && <span className="small muted" style={{ display: 'block' }}>{m.note}</span>}</span></label>
      <div className="row wrap" style={{ gap: 8, paddingLeft: 34 }}>
        {m.params?.map(([k, unit]) => <label key={k} className="row" style={{ gap: 6 }}><input className="num" inputMode="numeric" style={{ width: 72, minHeight: 42 }} aria-label={`${m.label} ${unit}`} value={r.params[k] ?? ''} disabled={!r.enabled || m.fixed} onChange={(e) => set(m.code, { params: { ...r.params, [k]: e.target.value === '' ? null : Number(e.target.value.replace(/\D/g, '')) } })} /><span className="small">{unit}</span></label>)}
        <select aria-label={`ระดับของ ${m.code}`} value={r.severity} disabled={!r.enabled || m.fixed} style={{ width: 'auto', minHeight: 42 }} onChange={(e) => set(m.code, { severity: e.target.value })}>{Object.entries(LEVEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></div></div>; })}</div>
    {error && <p role="alert" className="note bad">{error}</p>}{saved && !error && <p role="status" className="note ok">บันทึกแล้ว</p>}<button className="btn primary" disabled={busy}>บันทึกกฎของหอ</button></form>;
}

export function RatesForm({ rates, from }: { rates: { employment_type: string; pay_category: string; amount: number }[]; from: string }) {
  const { run, busy, error } = useAction(), [saved, setSaved] = useState(false);
  const get = (e: string, c: string) => rates.find((r) => r.employment_type === e && r.pay_category === c)?.amount;
  return <form className="stack" onChange={() => setSaved(false)} onSubmit={(e) => { e.preventDefault(); const f = new FormData(e.currentTarget); run('ward/rates', { effective_from: f.get('from'), rates: [...f].filter(([k, v]) => k.includes(':') && v !== '').map(([k, v]) => ({ employment_type: k.split(':')[0], pay_category: k.split(':')[1], amount: v })) }, { done: () => setSaved(true) }); }}>
    <div className="scroll"><table className="tbl"><thead><tr><th>ประเภทการจ้าง</th>{Object.values(PAY).map((p) => <th key={p}>{p}</th>)}</tr></thead><tbody>{Object.entries(EMPLOYMENT).map(([e, l]) => <tr key={e}><td>{l}</td>{Object.entries(PAY).map(([c, pl]) => <td key={c}><input type="number" min={0} step="0.01" name={`${e}:${c}`} aria-label={`${l} ${pl}`} defaultValue={get(e, c) ?? ''} style={{ width: 92, minHeight: 40 }} /></td>)}</tr>)}</tbody></table></div>
    <label className="field" style={{ maxWidth: 260 }}><span>เริ่มใช้วันที่</span><input type="date" name="from" defaultValue={from} required /></label><Save busy={busy} error={error} saved={saved} label="บันทึกอัตรา" /></form>;
}
