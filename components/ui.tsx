import { STATUS, type Issue, type Tone } from '@/lib/labels';
import { addDays, dShort, WD, weekday } from '@/lib/format';

export function Chip({ code, tone, incharge, size = '' }: { code: string; tone: Tone; incharge?: boolean; size?: '' | 'lg' | 'xs' }) {
  return <span className={`chip ${tone} ${size} ${incharge ? 'ic' : ''}`}>{code}{incharge && <span className="sr"> หัวหน้าเวร</span>}</span>;
}
export const Status = ({ s }: { s: string }) => <span className={`pill ${STATUS[s]?.tone}`}>{STATUS[s]?.label ?? s}</span>;
export const Issues = ({ items }: { items: Issue[] }) => items.length ? (
  <ul className="issues">{items.map((i, n) => <li key={n} className={i.level}>{i.message}</li>)}</ul>) : null;
const LEVELS = [['block', 'อนุมัติไม่ได้', 'bad'], ['override', 'ต้องมีเหตุผล', 'warn'], ['warn', 'ควรดู', 'warn'], ['info', '', 'off']] as const;
/** ทุกข้อที่ต้องรู้ก่อนอนุมัติ เรียงตามสิ่งที่ต้องทำ คำขอแลกตรวจสองคน ข้อที่เหมือนกันแสดงครั้งเดียว */
const keep = (s: string) => s.replace(/ /g, '\u00a0');
export function RuleChips({ items, empty, brief }: { items: Issue[]; empty?: boolean; brief?: boolean }) {
  if (!items.length) return empty ? <span className="rules"><span className="ok">ผ่านกฎทุกข้อ</span></span> : null;
  return <span className="rules">{LEVELS.filter(([level]) => !brief || level !== 'info').map(([level, label, cls]) => { const t = [...new Set(items.filter((i) => i.level === level).map((i) => keep(i.short ?? i.message)))]; return t.length > 0 && <span key={level} className={cls}>{label && <b className="b">{label} </b>}{t.join(' · ')}</span>; })}</span>;
}
export type Load = { shifts: number; nights: number; moved: number; doubles: number; hours: number };
export const LoadLine = ({ load }: { load: Load }) => <span className="small muted">สัปดาห์นั้นผู้รับมี {[`${load.shifts} เวร`, `${load.hours} ชม.`, `ดึก ${load.nights}`, load.doubles > 0 && `ควง ${load.doubles}`, load.moved > 0 && `รับจากคนอื่น ${load.moved}`].filter(Boolean).map((x) => keep(x as string)).join(' · ')}</span>;
export const Empty = ({ title, children }: { title: string; children?: React.ReactNode }) => <div className="card empty"><b>{title}</b>{children}</div>;

export type Bar = { start: string | Date; end: string | Date; code: string; tone: Tone; focus?: boolean };
/** แถบเวลา 72 ชม. รอบเวรที่สนใจ คนเหนื่อยดูแล้วรู้ทันทีว่าได้พักแค่ไหน */
export function RestStrip({ bars, date }: { bars: Bar[]; date: string }) {
  const first = addDays(date, -1), t0 = Date.parse(first + 'T00:00:00+07:00'), span = 72 * 3600e3;
  const focus = bars.find((b) => b.focus);
  const at = (t: string | Date) => Math.max(0, Math.min(1, (new Date(t).getTime() - t0) / span)) * 100;
  const gaps = focus ? [
    ['พักก่อนเวร', Math.min(...bars.filter((b) => !b.focus && +new Date(b.end) <= +new Date(focus.start)).map((b) => +new Date(focus.start) - +new Date(b.end)))],
    ['พักหลังเวร', Math.min(...bars.filter((b) => !b.focus && +new Date(b.start) >= +new Date(focus.end)).map((b) => +new Date(b.start) - +new Date(focus.end)))],
  ] as const : [];
  return (
    <div className="strip">
      <div className="track" aria-hidden>
        <i className="day" style={{ left: '33.33%' }} /><i className="day" style={{ left: '66.66%' }} />
        {bars.map((b, i) => { const l = at(b.start), r = at(b.end); return r > l && <span key={i} className={`bar ${b.tone} ${b.focus ? 'focus' : 'mine'}`} style={{ left: `${l}%`, width: `${r - l}%` }}>{b.code}</span>; })}
      </div>
      <div className="days" aria-hidden>{[0, 1, 2].map((n) => { const d = addDays(first, n); return <span key={n}>{WD[weekday(d)]} {dShort(d)}</span>; })}</div>
      {focus && <p className="small">{gaps.map(([l, ms]) => `${l} ${ms === Infinity ? 'มากกว่า 1 วัน' : ms === 0 ? 'ไม่มี (เวรควง)' : ms >= 48 * 3600e3 ? 'มากกว่า 2 วัน' : `${Math.round(ms / 3600e3)} ชม.`}`).join(' · ')}</p>}
    </div>
  );
}

const P = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round' } as const;
export const Icon = {
  cal: <svg viewBox="0 0 24 24" {...P} aria-hidden><rect x="3.5" y="5" width="17" height="15" rx="2.5" /><path d="M3.5 9.5h17M8 3v4M16 3v4" /></svg>,
  board: <svg viewBox="0 0 24 24" {...P} aria-hidden><path d="M7 7h13l-3-3M17 17H4l3 3" /></svg>,
  list: <svg viewBox="0 0 24 24" {...P} aria-hidden><path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01" /></svg>,
  check: <svg viewBox="0 0 24 24" {...P} aria-hidden><rect x="4" y="4" width="16" height="16" rx="3" /><path d="m8 12 3 3 5-6" /></svg>,
  menu: <svg viewBox="0 0 24 24" {...P} aria-hidden><circle cx="12" cy="8" r="3.5" /><path d="M5 20c.6-3.6 3.4-5.5 7-5.5s6.400 1.900 7 5.500" /></svg>,
  bell: <svg viewBox="0 0 24 24" {...P} aria-hidden><path d="M6 10a6 6 0 0 1 12 0c0 5 2 6 2 6H4s2-1 2-6M10 19.500a2.200 2.200 0 0 0 4 0" /></svg>,
  grid: <svg viewBox="0 0 24 24" {...P} aria-hidden><rect x="3.500" y="4" width="17" height="16" rx="2" /><path d="M9 4v16M3.500 9.500h17M3.500 15h17" /></svg>,
};
