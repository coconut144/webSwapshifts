'use client';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { Sheet } from './dialogs';
import { Chip } from './ui';
import { useAction } from '@/lib/client';
import { dLong, WD } from '@/lib/format';
import type { Tone } from '@/lib/labels';

export type Person = { id: string; name: string; full_name: string; position: string; ic: boolean };
export type Cell = { id: string; code: string; name: string; tone: Tone; incharge: boolean; time: string; started: boolean; status: string; changed: boolean; old: string | null; listing: string | null; flag?: { level: string; items: string[] } };
type Tpl = { code: string; name: string; tone: Tone; s: string; e: string };
type DayCol = { date: string; wd: number; off: boolean; today: boolean };
type Pick = { p: Person; d: DayCol; cells: Cell[] };

export function RosterGrid({ people, days, cells, leave, templates, locked, editor, head, me }: { people: Person[]; days: DayCol[]; cells: Record<string, Cell[]>; leave: string[]; templates: Tpl[]; locked: boolean; editor: boolean; head: boolean; me: string }) {
  const [pick, setPick] = useState<Pick | null>(null), [all, setAll] = useState(false), box = useRef<HTMLDivElement>(null), off = new Set(leave);
  useEffect(() => { const t = box.current?.querySelector<HTMLElement>('th.td'); if (t && box.current) box.current.scrollLeft = t.offsetLeft - 180; }, []);
  const has = new Set(Object.keys(cells).map((k) => k.split(':')[0])), idle = people.filter((p) => !has.has(p.id)), rows = all || idle.length === people.length ? people : people.filter((p) => has.has(p.id));
  const used = templates.filter((t) => Object.values(cells).some((c) => c.some((x) => x.code === t.code)));
  return (
    <>
      <div className="rosterbox" ref={box} tabIndex={0} role="region" aria-label="ตารางเวรรายเดือน เลื่อนดูได้">
        <table className="roster"><thead><tr><th>ชื่อ</th>{days.map((d) => <th key={d.date} scope="col" className={`num ${d.today ? 'td' : d.off ? 'we' : ''}`}>{+d.date.slice(8)}<br />{WD[d.wd]}</th>)}<th scope="col" className="sum">รวม</th></tr></thead>
          <tbody>{rows.map((p) => <tr key={p.id}><th scope="row" title={p.full_name} style={p.id === me ? { fontWeight: 600 } : undefined}>{p.name}{p.position !== 'RN' && <span className="muted small"> {p.position}</span>}</th>
            {days.map((d) => {
              const k = `${p.id}:${+d.date.slice(8)}`, c = cells[k] ?? [], f = c.flatMap((x) => (x.flag ? [x.flag] : [])), lv = f.some((x) => x.level === 'block') ? 'rv-block' : f.length ? 'rv-warn' : '';
              const cls = `${c.some((x) => x.changed) ? 'ch' : ''} ${c.some((x) => x.status === 'absent') ? 'absent' : ''} ${lv}`;
              const inner = <>{c.map((x) => <Chip key={x.id} code={x.code} tone={x.tone} incharge={x.incharge} />)}{!c.length && off.has(k) && <span className="small muted">ลา</span>}</>;
              return <td key={d.date} className={d.off ? 'we' : ''}>{editor || c.length ? <button className={cls} title={f.flatMap((x) => x.items).join('\n') || undefined} aria-label={`${p.name} วันที่ ${+d.date.slice(8)} ${c.map((x) => x.name).join(' ') || 'ว่าง'}${f.length ? ' ผิดกฎ ' + f.flatMap((x) => x.items).join(' ') : ''}`} onClick={() => setPick({ p, d, cells: c })}>{inner}</button> : <span className="c">{inner}</span>}</td>;
            })}<td className="sum num" title="จำนวนเวรในเดือน ไม่นับที่ไม่มา">{days.reduce((a, d) => a + (cells[`${p.id}:${+d.date.slice(8)}`] ?? []).filter((x) => x.status !== 'absent').length, 0) || ''}</td></tr>)}</tbody>
          <tfoot>{used.map((t) => <tr key={t.code}><th scope="row">RN เวร{t.name}</th>{days.map((d) => { const list = people.filter((p) => p.position === 'RN').flatMap((p) => cells[`${p.id}:${+d.date.slice(8)}`] ?? []).filter((x) => x.code === t.code && x.status !== 'absent'); const low = list.length > 0 && !list.some((x) => x.incharge); return <td key={d.date} className={`num ${low ? 'low' : d.off ? 'we' : ''}`} title={low ? 'ไม่มีหัวหน้าเวร' : undefined}>{list.length || ''}</td>; })}<td className="sum" /></tr>)}</tfoot></table>
      </div>
      {idle.length > 0 && idle.length < people.length && <button className="btn sm noprint" style={{ justifySelf: 'start' }} onClick={() => setAll(!all)}>{all ? 'ซ่อนคนที่ไม่มีเวร' : `แสดงคนที่ไม่มีเวรเดือนนี้ ${idle.length} คน`}</button>}
      <Sheet open={!!pick} onClose={() => setPick(null)} title={pick ? `${pick.p.name} ${dLong(pick.d.date)}` : ''}>
        {pick && <CellEditor key={pick.p.id + pick.d.date} pick={pick} templates={templates} locked={locked} editor={editor} head={head} onLeave={off.has(`${pick.p.id}:${+pick.d.date.slice(8)}`)} close={() => setPick(null)} />}
      </Sheet>
    </>
  );
}

function CellEditor({ pick, templates, locked, editor, head, onLeave, close }: { pick: Pick; templates: Tpl[]; locked: boolean; editor: boolean; head: boolean; onLeave: boolean; close: () => void }) {
  const [codes, setCodes] = useState<Record<string, boolean>>(Object.fromEntries(pick.cells.map((c) => [c.code, c.incharge]))), [reason, setReason] = useState('');
  const { run, busy, error } = useAction();
  const before = JSON.stringify(Object.entries(Object.fromEntries(pick.cells.map((c) => [c.code, c.incharge]))).sort()), dirty = JSON.stringify(Object.entries(codes).sort()) !== before;
  const toggle = (c: string) => setCodes(({ ...x }) => { if (c in x) delete x[c]; else x[c] = false; return x; });
  return (
    <div className="stack">
      {onLeave && <p className="note warn">วันนี้มีวันลาบันทึกไว้</p>}
      {pick.cells.map((c) => <div key={c.id} className="stack-s"><div className="row"><Chip code={c.code} tone={c.tone} incharge={c.incharge} /><span className="grow">{c.time} น.{c.incharge && ' หัวหน้าเวร'}{c.changed && <span className="small muted" style={{ display: 'block' }}>ขึ้นแทน {c.old}</span>}{c.flag && <span className="small" style={{ display: 'block', color: c.flag.level === 'block' ? 'var(--bad)' : 'var(--warn)' }}>{c.flag.items.join(' · ')}</span>}</span>{c.listing && <Link className="btn sm" href={`/listing/${c.listing}`}>ดูใบขอ</Link>}</div>
        {head && c.started && !locked && <div className="row" role="group" aria-label="การขึ้นเวรจริง">{([['worked', 'ขึ้นเวรจริง'], ['absent', 'ไม่มา']] as const).map(([s, l]) => <button key={s} className="opt grow" style={{ justifyContent: 'center' }} aria-pressed={c.status === s} disabled={busy} onClick={() => run('ward/attendance', { entryId: c.id, status: c.status === s ? 'scheduled' : s }, { done: close })}>{l}</button>)}</div>}</div>)}
      {editor && <>
        <fieldset style={{ border: 0, padding: 0, margin: 0 }} className="stack-s"><legend className="b small">{locked ? 'แก้เวรหลังล็อก' : 'เวรในวันนี้'}</legend><div className="opts">{templates.map((t) => <button key={t.code} className="opt" aria-pressed={t.code in codes} onClick={() => toggle(t.code)}>{t.code} {t.name}</button>)}</div></fieldset>
        {Object.keys(codes).map((c) => <label key={c} className="check"><input type="checkbox" checked={codes[c]} onChange={(e) => setCodes({ ...codes, [c]: e.target.checked })} /><span>เป็นหัวหน้าเวร{templates.find((t) => t.code === c)?.name}{codes[c] && !pick.p.ic && <span className="small" style={{ color: 'var(--warn)', display: 'block' }}>คนนี้ยังไม่ได้ตั้งว่าเป็นหัวหน้าเวรได้</span>}</span></label>)}
        {locked && <label className="field"><span>เหตุผลที่แก้</span><input value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} /><small>ระบบจะออกเลขใบแก้ไขเพิ่มเติม</small></label>}
        {dirty && !locked && pick.cells.length > 0 && <p className="small muted">ถ้าเวรเดิมมีประกาศที่เดินเรื่องอยู่ ระบบจะปิดประกาศและแจ้งทั้งสองฝ่าย</p>}
        {error && <p role="alert" className="note bad">{error}</p>}
        <button className="btn primary" disabled={!dirty || busy || (locked && !reason.trim())} onClick={() => run('ward/roster/cell', { userId: pick.p.id, date: pick.d.date, codes: Object.entries(codes).map(([code, incharge]) => ({ code, incharge })), reason }, { done: close })}>{busy ? 'กำลังบันทึก…' : 'บันทึกเวร'}</button></>}
      {!editor && error && <p role="alert" className="note bad">{error}</p>}
    </div>
  );
}
