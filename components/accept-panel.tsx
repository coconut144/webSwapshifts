'use client';
import { useState } from 'react';
import { ActionButton } from './dialogs';
import { Chip, Issues } from './ui';
import type { Issue, Tone } from '@/lib/labels';

type Option = { id: string; code: string; tone: Tone; incharge: boolean; label: string; time: string; mine: Issue[]; theirs: Issue[] };
const blocked = (i: Issue[]) => i.some((x) => x.level === 'block');

export function AcceptPanel({ id, issues, label, options, poster }: { id: string; issues: Issue[]; label: string; options?: Option[]; poster?: string }) {
  const [pick, setPick] = useState<string | null>(null);
  const o = options?.find((x) => x.id === pick), usable = options?.filter((x) => !blocked(x.mine) && !blocked(x.theirs)) ?? [];
  const off = options?.filter((x) => !usable.includes(x)) ?? [];
  const warns = options ? (o ? o.mine : []) : issues;
  return (
    <section className="stack part">
      {options && <><h2>เลือกเวรของคุณที่จะแลกให้ {poster}</h2>
        {usable.length ? <div className="opts" role="group">{usable.map((x) => <button key={x.id} className="opt" style={{ gap: 8 }} aria-pressed={pick === x.id} onClick={() => setPick(x.id)}><Chip code={x.code} tone={x.tone} incharge={x.incharge} size="xs" />{x.label}</button>)}</div>
          : <p className="muted">{options.length ? 'เวรของคุณในช่วงที่เปิดรับแลกกันไม่ได้ตามกฎของหอ' : 'คุณไม่มีเวรในวันที่ผู้ประกาศเปิดรับ'}</p>}
        {off.length > 0 && <details><summary className="small muted">เวรที่แลกไม่ได้ {off.length} เวร</summary><ul className="small" style={{ margin: '8px 0 0', paddingLeft: 18 }}>{off.map((x) => <li key={x.id}>{x.label} {x.code}: {blocked(x.mine) ? x.mine.find((i) => i.level === 'block')!.message : `${poster} ${x.theirs.find((i) => i.level === 'block')!.message}`}</li>)}</ul></details>}</>}
      <Issues items={warns} />
      {o && o.theirs.length > 0 && <div className="stack-s"><b className="small b">ฝั่ง {poster}</b><Issues items={o.theirs} /></div>}
      {blocked(issues) ? <p className="note bad">คุณรับเวรนี้ไม่ได้ตามกฎด้านบน</p>
        : (!options || usable.length > 0) && <div className="actions"><ActionButton tone="primary" pin disabled={!!options && !o} label={options && !o ? 'เลือกเวรก่อน' : 'รับเวรนี้'} title={`รับ${label}`} path={`listings/${id}/accept`} body={{ offeredEntryId: pick }} done="รับแล้ว รอผู้ประกาศลงนาม">
          <p>ข้าพเจ้ายินยอมปฏิบัติงานแทนและรับผิดชอบงานในผลัดดังกล่าว{o && ` โดยแลกกับเวร ${o.code} ${o.label}`} มีผลเมื่อหัวหน้าหออนุมัติ</p>
          {warns.length > 0 && <Issues items={warns} />}</ActionButton></div>}
    </section>
  );
}
