'use client';
import { useEffect, useId, useRef, useState } from 'react';
import { useAction } from '@/lib/client';

export function Sheet({ open, onClose, title, children }: { open: boolean; onClose: () => void; title: string; children: React.ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null), id = useId();
  useEffect(() => { const d = ref.current!; if (open && !d.open) d.showModal(); if (!open && d.open) d.close(); }, [open]);
  return (
    <dialog ref={ref} aria-labelledby={id} onClose={onClose} onClick={(e) => e.target === ref.current && onClose()}>
      {open && <div className="sheet"><h2 id={id} style={{ fontSize: '1.25rem' }}>{title}</h2>{children}</div>}
    </dialog>
  );
}

/** ปุ่มเดียวจบ: ยืนยัน ใส่เหตุผลหรือ PIN แล้วส่ง */
export function ActionButton({ path, body, label, title, children, pin, reason, minReason = 0, reasonLabel = 'เหตุผล', tone = '', disabled, small, done, confirm = true }: {
  path: string; body?: Record<string, unknown>; label: string; title?: string; children?: React.ReactNode; pin?: boolean; reason?: 'required' | 'optional'; minReason?: number; reasonLabel?: string;
  tone?: '' | 'primary' | 'danger'; disabled?: boolean; small?: boolean; done?: string; confirm?: boolean;
}) {
  const [open, setOpen] = useState(false), [p, setP] = useState(''), [why, setWhy] = useState(''), [toast, setToast] = useState('');
  const { run, busy, error, setError } = useAction();
  const close = () => { setOpen(false); setP(''); setError(null); };
  const submit = async () => {
    const r = await run(path, { ...body, ...(pin ? { pin: p } : {}), ...(reason ? { reason: why } : {}) });
    if (r) { close(); if (done) { setToast(done); setTimeout(() => setToast(''), 3500); } } else setP('');
  };
  const cls = `btn ${tone} ${small ? 'sm' : 'grow'}`;
  return (
    <>
      <button className={cls} disabled={disabled || (busy && !open)} onClick={() => (confirm || pin || reason ? setOpen(true) : submit())}>{label}</button>
      {!open && error && <p role="alert" className="note bad small" style={{ flexBasis: '100%' }}>{error}</p>}
      <Sheet open={open} onClose={close} title={title ?? label}>
        <form className="stack" onSubmit={(e) => { e.preventDefault(); submit(); }}>
          {children}
          {reason && <label className="field"><span>{reasonLabel}{reason === 'optional' && ' (ไม่บังคับ)'}</span><textarea rows={2} maxLength={300} value={why} onChange={(e) => setWhy(e.target.value)} required={reason === 'required'} autoFocus />
            <small>{minReason > 0 && why.trim().length < minReason && `อย่างน้อย ${minReason} ตัวอักษร `}อย่าใส่ชื่อผู้ป่วย HN หรือรายละเอียดอาการป่วย</small></label>}
          {pin && <PinField value={p} onChange={setP} autoFocus={!reason} />}
          {error && <p role="alert" className="note bad">{error}</p>}
          <div className="row"><button type="button" className="btn grow" onClick={close}>กลับ</button>
            <button className={`btn grow ${tone === 'danger' ? 'danger' : 'primary'}`} disabled={busy || (pin && p.length !== 6) || why.trim().length < minReason}>{busy ? 'กำลังส่ง…' : label}</button></div>
        </form>
      </Sheet>
      {toast && <div className="toast" role="status">{toast}</div>}
    </>
  );
}

export function PinField({ value, onChange, autoFocus, label = 'PIN 6 หลักเพื่อลงนาม' }: { value: string; onChange: (v: string) => void; autoFocus?: boolean; label?: string }) {
  return <label className="field" style={{ textAlign: 'center' }}><span>{label}</span>
    <input className="pin" inputMode="numeric" autoComplete="off" maxLength={6} value={value} autoFocus={autoFocus} onChange={(e) => onChange(e.target.value.replace(/\D/g, ''))} /></label>;
}
