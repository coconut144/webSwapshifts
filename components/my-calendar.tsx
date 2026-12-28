'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Sheet } from './dialogs';
import { Chip } from './ui';
import { useAction } from '@/lib/client';
import { dLong, WD, weekday } from '@/lib/format';
import { REASON, type Tone } from '@/lib/labels';

type Shift = { id: string; code: string; name: string; tone: Tone; incharge: boolean; time: string; swapped: boolean; future: boolean; urgent: boolean; listing: string | null; absent: boolean; flags: { level: string; text: string }[] };
type Offer = { id: string; code: string; tone: Tone; kind: string; who: string; line: string; color?: string };
type Option = { code: string; level: string; short: string | null; message: string | null; tone: Tone };
export type Day = { date: string; holiday: string | null; leave: string | null; shifts: Shift[]; offers: Offer[]; options: Option[] };
const worst = (xs: { level: string }[]) => (xs.some((x) => x.level === 'block') ? 'block' : xs.some((x) => x.level === 'override' || x.level === 'warn') ? 'warn' : '');

export function MyCalendar({ days, today, free, view = 'mine' }: { days: Day[]; today: string; free: { d: string; label: string }[]; view?: 'mine' | 'free' }) {
  const [open, setOpen] = useState<Day | null>(null);
  return (
    <>
      <div className="cal">
        {WD.map((w) => <span key={w} className="wd" aria-hidden>{w}</span>)}
        {Array.from({ length: weekday(days[0].date) }, (_, i) => <span key={i} />)}
        {days.map((d) => {
          const fl = view === 'mine' ? worst(d.shifts.flatMap((s) => s.flags)) : '', opts = view === 'free' ? d.options.filter((o) => o.level !== 'block') : [];
          const cls = `d ${d.date === today ? 'today' : ''} ${d.date < today ? 'past' : ''} ${d.holiday ? 'hol' : ''} ${fl ? `fl-${fl}` : ''}`;
          const body = <><span aria-hidden className="num">{+d.date.slice(8)}</span><span className="chips">{d.shifts.map((s) => <Chip key={s.id} code={s.code} tone={s.tone} incharge={s.incharge} />)}
</span>
            {opts.length > 0 && (opts.some((o) => o.level === 'ok') ? <span className="ofr">ได้ {opts.filter((o) => o.level === 'ok').length}</span> : <span className="ofr care">ระวัง</span>)}
            {d.leave && <span className="lv">ลา</span>}{view === 'mine' && d.offers.length > 0 && <span className="ofr">รับได้{d.offers.length > 1 && ` ${d.offers.length}`}</span>}
            {d.shifts.some((s) => s.listing) ? <i className="flag" /> : d.shifts.some((s) => s.swapped) && <i className="flag sw" />}</>;
          const label = `${dLong(d.date)} ${d.shifts.map((s) => `เวร${s.name}`).join(' ') || 'หยุด'}${d.shifts.some((s) => s.listing) ? ' กำลังเดินเรื่อง' : ''}${fl ? ' เกินเกณฑ์' : ''}${d.offers.length ? ` มี ${d.offers.length} ประกาศที่คุณรับได้` : ''}${opts.length ? ` รับเพิ่มได้ ${opts.map((o) => o.code).join(' ')}` : ''}`;
          const tap = d.shifts.length > 0 || d.offers.length > 0 || (view === 'free' && d.options.length > 0);
          return tap ? <button key={d.date} className={cls} aria-label={label} onClick={() => setOpen(d)}>{body}</button> : <span key={d.date} className={cls} title={d.holiday ?? undefined}>{body}</span>;
        })}
      </div>
      <p className="legend">{view === 'mine' ? <><span><i />กำลังหาคนหรือรออนุมัติ</span><span><i className="sw" />เวรที่แลกมา</span><span><b className="lg-frame block" />ผิดกฎระดับห้าม</span><span><b className="lg-frame" />เกินเกณฑ์หรือควรระวัง</span><span><b className="ofr" style={{ position: 'static' }}>รับได้</b>มีประกาศที่คุณรับได้</span></>
        : <><span><b className="ofr" style={{ position: 'static' }}>ได้ 2</b>รับเพิ่มได้ 2 ผลัด</span><span><b className="ofr care" style={{ position: 'static' }}>ระวัง</b>รับได้แต่มีข้อควรระวัง</span></>}<span><b style={{ borderBottom: '2px solid' }}>ช</b>ขีดใต้ = หัวหน้าเวร</span></p>
      <Sheet open={!!open} onClose={() => setOpen(null)} title={open ? dLong(open.date) : ''}>
        {open?.shifts.map((s) => <ShiftPanel key={s.id} s={s} free={free} single={open.shifts.length === 1} />)}
        {open && open.offers.length > 0 && <div className={`stack-s ${open.shifts.length ? 'part' : ''}`}><h3>ประกาศที่คุณรับได้</h3><div className="list">{open.offers.map((o) => <Link key={o.id} href={`/listing/${o.id}`}><Chip code={o.code} tone={o.tone} /><span className="grow">{o.kind === 'swap' ? 'ขอแลก' : 'หาคนแทน'} · {o.who}<span className="small" style={{ display: 'block', color: o.color }}>{o.line}</span></span></Link>)}</div></div>}
        {open && view === 'free' && open.options.length > 0 && <div className={`stack-s ${open.shifts.length || open.offers.length ? 'part' : ''}`}><h3>ถ้ารับเวรเพิ่มวันนี้</h3>
          <ul className="options">{open.options.map((o) => <li key={o.code}><Chip code={o.code} tone={o.tone} size="xs" /><span><b className="b" style={{ color: o.level === 'ok' ? 'var(--ok)' : o.level === 'block' ? 'var(--bad)' : 'var(--warn)' }}>{o.level === 'ok' ? 'รับได้' : o.level === 'block' ? 'รับไม่ได้' : 'รับได้ แต่ควรระวัง'}</b>{o.level !== 'ok' && <span className="small muted" style={{ display: 'block' }}>{o.level === 'block' ? o.message : o.short}</span>}</span></li>)}</ul>
          {open.offers.length === 0 && <p className="small muted">วันนี้ยังไม่มีประกาศ ระบบจะแจ้งเมื่อมีคนหาคนแทนหรือขอแลกที่คุณรับได้</p>}</div>}
      </Sheet>
    </>
  );
}

function ShiftPanel({ s, free, single }: { s: Shift; free: { d: string; label: string }[]; single: boolean }) {
  const [kind, setKind] = useState<'cover' | 'swap' | null>(null), [reason, setReason] = useState('personal'), [detail, setDetail] = useState(''), [dates, setDates] = useState<string[]>([]);
  const { run, busy, error } = useAction();
  const router = useRouter();
  return (
    <div className={`stack ${single ? '' : 'part'}`}>
      <div className="row"><Chip code={s.code} tone={s.tone} incharge={s.incharge} /><span><b className="b">เวร{s.name}</b> {s.time} น.{s.incharge && ' หัวหน้าเวร'}</span></div>
      {s.flags.length > 0 && <div className={`note ${worst(s.flags) === 'block' ? 'bad' : 'warn'}`}><b className="b">เวรนี้เกินเกณฑ์</b><ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>{s.flags.map((f, i) => <li key={i}>{f.text}</li>)}</ul></div>}
      {s.listing ? <Link className="btn primary" href={`/listing/${s.listing}`}>ดูประกาศของเวรนี้</Link>
        : !s.future ? <p className="muted">{s.absent ? 'บันทึกว่าไม่ได้มาขึ้นเวร' : 'เวรนี้เริ่มหรือจบไปแล้ว'}</p>
        : <>
          {s.urgent && <p className="note warn">ใกล้ถึงเวลาเวรแล้ว จะส่งเป็นประกาศด่วนและแจ้งหัวหน้าเวรด้วย</p>}
          <div className="row wrap" role="group" aria-label="ต้องการอะไร">
            <button className="opt grow" style={{ justifyContent: 'center' }} aria-pressed={kind === 'cover'} onClick={() => setKind('cover')}>หาคนอยู่แทน</button>
            <button className="opt grow" style={{ justifyContent: 'center' }} aria-pressed={kind === 'swap'} onClick={() => setKind('swap')}>ขอแลกเวร</button></div>
          {kind && <>
            <p className="small muted">{kind === 'cover' ? 'ผู้รับขึ้นเวรนี้แทนคุณ และค่าเวรนับให้ผู้รับ' : 'ผู้รับขึ้นเวรนี้แทนคุณ แล้วคุณขึ้นเวรของเขาหนึ่งเวร'}</p>
            <fieldset className="plain stack"><legend className="b minor">เหตุผล</legend>
              <div className="opts">{Object.entries(REASON).map(([k, v]) => <button key={k} type="button" className="opt" aria-pressed={reason === k} onClick={() => setReason(k)}>{v}</button>)}</div>
              <label className="field"><span>รายละเอียด (ไม่บังคับ)</span><textarea rows={3} maxLength={300} value={detail} onChange={(e) => setDetail(e.target.value)} placeholder="เช่น ไปงานรับปริญญาน้องที่ต่างจังหวัด" />
                <small>เห็นเฉพาะคุณ ผู้รับเวร และผู้อนุมัติ อย่าใส่ชื่อผู้ป่วย HN หรือรายละเอียดอาการป่วย</small></label></fieldset>
            {kind === 'swap' && <details><summary className="b small">ระบุวันที่ยอมขึ้นแทน ({dates.length ? `${dates.length} วัน` : 'วันไหนก็ได้'})</summary>
              <div className="opts" style={{ marginTop: 8 }}>{free.map(({ d, label }) => <button key={d} type="button" className="opt num" aria-pressed={dates.includes(d)} onClick={() => setDates(dates.includes(d) ? dates.filter((x) => x !== d) : [...dates, d])}>{label}</button>)}</div></details>}
            {error && <p role="alert" className="note bad">{error}</p>}
            <button className="btn primary" disabled={busy} onClick={() => run('listings', { entryId: s.id, kind, reason, detail, wantedDates: kind === 'swap' ? dates : [] }, { refresh: false, done: (r) => router.push(`/listing/${r.id}`) })}>{busy ? 'กำลังลงประกาศ…' : 'ลงประกาศ'}</button>
          </>}
        </>}
    </div>
  );
}
