import { AcceptPanel } from '@/components/accept-panel';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionButton } from '@/components/dialogs';
import { Chip, Issues, LoadLine, RestStrip, RuleChips, Status, type Load } from '@/components/ui';
import { requireUser } from '@/lib/auth';
import { asUser } from '@/lib/db';
import { dLong, dShort, range, stamp, until, WD, weekday } from '@/lib/format';
import { EVENT, kindLabel, REASON, type Issue } from '@/lib/labels';
import { LISTING, shiftsAround } from '@/lib/queries';

export const metadata = { title: 'รายละเอียดประกาศ' };
export default async function Listing({ params }: { params: Promise<{ id: string }> }) {
  const u = await requireUser(), { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const d = await asUser(u.id, async (q) => {
    const [l] = await q(`${LISTING} where l.id = $1`, [id]);
    if (!l) return null;
    const poster = l.poster_id === u.id, taker = l.taker_id === u.id, head = u.roles.includes('ward_head');
    const open = l.status === 'open' && !poster && l.starts_at > new Date();
    return {
      l, poster, taker, head,
      incharge: l.status === 'pending_approval' && (await q('select app.is_incharge_for($1) r', [id]))[0].r as boolean,
      rules: ['matched', 'pending_approval'].includes(l.status) && (poster || taker || head || l.status === 'pending_approval') ? (await q('select app.rules_for_listing($1) r', [id]))[0].r : null,
      mine: open && l.kind === 'cover' ? (await q('select app.rules_for_me($1) r', [id]))[0].r as Issue[] : null,
      options: open && l.kind === 'swap' ? await q(`select o.entry_id, o.mine, o.theirs, e.duty_date, e.is_incharge, t.code, t.name, t.pay_category tone, lower(e.period) s, upper(e.period) f
        from app.swap_options($1) o join app.roster_entries e on e.id = o.entry_id join app.shift_templates t on t.id = e.shift_template_id order by e.period`, [id]) : null,
      around: poster ? null : await shiftsAround(q, l.taker_id && !taker ? l.taker_id : u.id, l.duty_date, [l.roster_entry_id, l.offered_entry_id], id),
      logs: await q('select g.event, g.reason, g.created_at, coalesce(a.nickname, a.full_name) actor from app.approval_logs g left join app.users a on a.id = g.actor_id where g.listing_id = $1 order by g.id', [id]),
      load: head || l.status === 'pending_approval' ? (await q('select app.taker_load($1) r', [id]))[0].r as Load | null : null,
      docs: await q('select id, doc_no, status from app.documents where listing_id = $1', [id]),
    };
  });
  if (!d) notFound();
  const { l, poster, taker, head } = d, party = poster || taker, pname = l.poster_nick ?? l.poster_name, tname = l.taker_nick ?? l.taker_name;
  const live = l.starts_at > new Date(), S = l.status as string;
  const order = ['open', 'matched', 'pending_approval', 'approved'], at = S === 'provisional' ? 2 : S === 'cancel_requested' ? 3 : order.indexOf(S);
  const steps = [['ลงประกาศ', stamp(l.created_at)], [tname ? `${tname} รับเวรและลงนาม` : 'รอคนรับเวร', l.taker_signed_at ? stamp(l.taker_signed_at) : ''],
    [l.poster_signed_at ? `${pname} ลงนาม` : `${pname} ตรวจและลงนาม`, l.poster_signed_at ? stamp(l.poster_signed_at) : l.sign_deadline ? `ภายใน ${stamp(l.sign_deadline)}` : ''],
    [S === 'provisional' ? 'หัวหน้าเวรรับรองแล้ว รอหัวหน้าหออนุมัติย้อนหลัง' : 'หัวหน้าหออนุมัติ ตารางเปลี่ยน', l.decided_at ? stamp(l.decided_at) : '']];
  const formal = head && !party;
  const all = d.rules ? [...d.rules.taker, ...d.rules.poster] as Issue[] : [], blocks = all.filter((i) => i.level === 'block'), over = all.some((i) => i.level === 'override');
  const now = S === 'approved' || S === 'cancel_requested' ? steps.length : S === 'provisional' ? 3 : at + 1;
  const Leg = ({ who, o }: { who: string; o?: boolean }) => <div className="row"><Chip code={o ? l.o_code : l.code} tone={o ? l.o_tone : l.tone} incharge={o ? l.o_incharge : l.is_incharge} />
    <span className="grow"><b className="b">{who}</b> ขึ้น{WD[weekday(o ? l.o_date : l.duty_date)]} {dShort(o ? l.o_date : l.duty_date)} <span className="num">{range(o ? l.o_start : l.e_start, o ? l.o_end : l.e_end)}</span></span></div>;

  return (
    <main className="stack">
      <section className="card hero">
        <div className="row wrap" style={{ gap: 8 }}><Status s={S} /><span className="pill">{kindLabel(l as any, formal)}</span>{l.is_urgent && <span className="pill bad">ด่วน</span>}</div>
        <div className="row" style={{ gap: 14 }}><Chip code={l.code} tone={l.tone} incharge={l.is_incharge} size="lg" />
          <div className="grow"><h1 className="big">เวร{l.shift_name} {dLong(l.duty_date)}</h1><p className="muted">{range(l.e_start, l.e_end)} น.{l.is_incharge && ' หัวหน้าเวร'}{live && S === 'open' && ` · ${until(l.starts_at)}`}</p></div></div>
        <p>เวรของ {poster ? 'คุณ' : pname} <span className="muted">เพราะ{REASON[l.reason]}</span></p>
        {l.reason_detail && <p className="note" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}><span className="small muted" style={{ display: 'block' }}>รายละเอียดเหตุผล</span>{l.reason_detail}</p>}
        {l.kind === 'swap' && !l.o_code && <p>ยอมขึ้นแทน: {l.wanted_dates ? l.wanted_dates.map(dShort).join(', ') : 'วันไหนก็ได้ที่ไม่ชนกับเวรเดิม'}</p>}
        {tname && <div className="stack-s part"><span className="small muted">{['approved', 'provisional', 'cancel_requested'].includes(S) ? 'ตารางใหม่' : 'ถ้าอนุมัติแล้ว'}</span><Leg who={taker ? 'คุณ' : tname} />{l.o_code && <Leg who={poster ? 'คุณ' : pname} o />}</div>}
        {d.around && live && <div className="stack-s part"><span className="small muted">{taker || !l.taker_id ? 'เวรของคุณช่วงนั้น' : `เวรของ ${tname} ช่วงนั้น`}</span><RestStrip date={l.duty_date} bars={[...d.around, { start: l.e_start, end: l.e_end, code: l.code, tone: l.tone, focus: true }]} /></div>}
        {d.load && <p><LoadLine load={d.load} /></p>}
        {l.decision_reason && ['rejected', 'reversed'].includes(S) && <p className="note bad">เหตุผล: {l.decision_reason}</p>}
      </section>

      {d.mine && <AcceptPanel id={l.id} issues={d.mine} label={`เวร${l.shift_name} ${WD[weekday(l.duty_date)]} ${dShort(l.duty_date)}`} />}
      {d.options && <AcceptPanel id={l.id} issues={[]} label={`เวร${l.shift_name} ${WD[weekday(l.duty_date)]} ${dShort(l.duty_date)}`} poster={pname}
        options={d.options.map((o) => ({ id: o.entry_id, code: o.code, tone: o.tone, incharge: o.is_incharge, label: `${WD[weekday(o.duty_date)]} ${dShort(o.duty_date)}`, time: range(o.s, o.f), mine: o.mine, theirs: o.theirs }))} />}

      {d.rules && (d.rules.taker.length > 0 || d.rules.poster.length > 0) && <section className="stack part"><h2>{head && !party ? 'สิ่งที่ควรดูก่อนอนุมัติ' : 'หัวหน้าหอจะเห็นคำเตือนนี้'}</h2>
        {d.rules.taker.length > 0 && <div className="stack-s">{d.rules.poster.length > 0 && <b className="b small">{tname}</b>}<Issues items={d.rules.taker} /></div>}
        {d.rules.poster.length > 0 && <div className="stack-s"><b className="b small">{pname}</b><Issues items={d.rules.poster} /></div>}
        {formal && blocks.length > 0 ? <p className="note bad">อนุมัติไม่ได้จนกว่าจะแก้ข้อที่มีเครื่องหมาย × หรือเลือกไม่อนุมัติ</p> : formal && over && <p className="note warn">เกินเกณฑ์ชั่วโมงทำงาน ถ้าจะอนุมัติต้องพิมพ์เหตุผล ระบบเก็บไว้ในประวัติ</p>}</section>}

      {!party && !head && S !== 'open' && <p className="note">{['matched', 'pending_approval', 'approved', 'provisional', 'cancel_requested'].includes(S) ? 'เวรนี้มีคนรับแล้ว' : 'ประกาศนี้ปิดแล้ว'} <Link href="/board">ดูเวรอื่นบนกระดาน</Link></p>}
      {head && party && ['pending_approval', 'provisional'].includes(S) && <p className="note warn">คุณเป็นคู่ของรายการนี้ ต้องให้ผู้รักษาการอนุมัติ</p>}
      {poster && S === 'open' && <p className="note">แจ้งเพื่อนที่ขึ้นแทนได้แล้ว คุณยังเป็นเจ้าของเวรจนกว่าหัวหน้าหอจะอนุมัติ</p>}
      {d.docs.map((x) => <a key={x.id} className="btn" href={`/api/documents/${x.id}/pdf`} target="_blank">เปิดใบขอ {x.doc_no}{x.status === 'void' && ' (VOID)'}</a>)}
      <details className="fold part"><summary><span>{at >= 0 && now < steps.length ? <>ขั้นที่ {now + 1} จาก {steps.length} <span className="muted" style={{ fontWeight: 400 }}>{steps[now][0]}</span></> : 'ประวัติของรายการนี้'}</span></summary><div className="stack">
        {at >= 0 && <ol className="steps">{steps.map(([t, s], i) => { const done = S === 'approved' || S === 'cancel_requested' || (S === 'provisional' ? i < 3 : i <= at); return <li key={i} className={done ? 'done' : i === at + 1 ? 'now' : ''}><span>{t}{s && <span className="muted small"><br />{s}</span>}</span></li>; })}</ol>}
        {d.logs.length > 0 && <><h3>ประวัติ</h3><ul className="stack" style={{ listStyle: 'none', padding: 0, margin: 0 }}>{d.logs.map((g, i) => <li key={i}>{EVENT[g.event] ?? g.event}<span className="muted small"><br />{g.actor ?? 'ระบบ'} · {stamp(g.created_at)}{g.reason && !REASON[g.reason] && ` · ${g.reason}`}</span></li>)}</ul></>}</div></details>
      <div className="quiet">
        {party && live && (poster ? ['open', 'matched', 'pending_approval'] : ['matched', 'pending_approval']).includes(S) && <ActionButton tone="danger" label={poster ? 'ยกเลิกประกาศ' : 'ถอนตัว'} path={`listings/${id}/withdraw`} done={poster ? 'ยกเลิกแล้ว' : 'ถอนตัวแล้ว'}><p>{poster ? 'คุณยังต้องขึ้นเวรนี้เอง' : 'ประกาศจะเปิดหาคนใหม่ และคุณไม่ต้องขึ้นเวรนี้'}</p></ActionButton>}
        {party && live && S === 'approved' && <ActionButton reason="required" label="ขอยกเลิก" title="ขอหัวหน้าหอยกเลิกรายการนี้" path={`listings/${id}/cancel-request`} done="ส่งคำขอแล้ว"><p>ระหว่างรอ ทุกคนยังต้องขึ้นเวรตามที่อนุมัติไว้</p></ActionButton>}
      </div>
      <div className="actions">
        {poster && S === 'matched' && <><ActionButton tone="primary" pin label="ลงนามและส่ง" title={`ยืนยันให้ ${tname} ขึ้นเวรแทน`} path={`listings/${id}/sign`} done="ส่งให้หัวหน้าหอแล้ว"><p>ข้าพเจ้ายินยอมให้ {l.taker_name} ปฏิบัติงานแทนในผลัดนี้{l.o_code && ` และจะปฏิบัติงานแทนในเวร${l.o_name} ${dShort(l.o_date)}`} จนกว่าหัวหน้าหอจะอนุมัติ คุณยังเป็นเจ้าของเวร</p></ActionButton>
          <ActionButton label="ไม่รับคู่นี้" path={`listings/${id}/decline`} done="เปิดหาคนใหม่แล้ว"><p>ประกาศจะกลับไปเปิดให้คนอื่นรับ</p></ActionButton></>}
        {head && !party && ['pending_approval', 'provisional'].includes(S) && <><ActionButton tone="primary" pin disabled={blocks.length > 0} {...(over ? { reason: 'required' as const, minReason: 10, reasonLabel: 'เหตุผลที่อนุมัติแม้เกินเกณฑ์ชั่วโมง' } : {})} label="อนุมัติ" title={S === 'provisional' ? 'อนุมัติย้อนหลัง' : 'อนุมัติและเปลี่ยนตารางเวร'} path={`listings/${id}/approve`} done="อนุมัติแล้ว"><p>{S === 'provisional' ? 'ตารางเปลี่ยนไปแล้วตอนหัวหน้าเวรรับรอง การอนุมัติจะออกเลขที่เอกสาร' : `${tname} จะเป็นเจ้าของเวรนี้ และระบบออกใบขอพร้อมเลขที่`}</p><RuleChips items={all} /></ActionButton>
          <ActionButton tone="danger" pin reason="required" label="ไม่อนุมัติ" path={`listings/${id}/reject`} done="แจ้งทั้งสองฝ่ายแล้ว" /></>}
        {d.incharge && l.is_urgent && live && <ActionButton tone={head ? '' : 'primary'} pin disabled={blocks.length > 0} {...(over ? { reason: 'required' as const, minReason: 10, reasonLabel: 'เหตุผลที่รับรองแม้เกินเกณฑ์ชั่วโมง' } : {})} label="รับรองฉุกเฉิน" title="รับรองให้ขึ้นเวรแทนก่อน" path={`listings/${id}/provisional-approve`} done="ตารางเปลี่ยนแล้ว"><p>ใช้เมื่อหัวหน้าหออนุมัติไม่ทัน ตารางเปลี่ยนทันที และหัวหน้าหอต้องอนุมัติย้อนหลัง</p></ActionButton>}
        {head && !party && S === 'cancel_requested' && <><ActionButton tone="danger" pin label="ให้ยกเลิก" title="ยกเลิกและคืนตารางเดิม" path={`listings/${id}/cancel-approve`} done="คืนตารางเดิมแล้ว"><p>{pname} จะกลับมาขึ้นเวรนี้ และใบขอเดิมเป็น VOID</p></ActionButton><ActionButton pin reason="optional" label="ไม่ให้ยกเลิก" path={`listings/${id}/cancel-deny`} /></>}
      </div>
    </main>
  );
}
