'use client';
import { useEffect, useState } from 'react';
import { api } from '@/lib/client';

const bytes = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
export function PushToggle({ publicKey, shared }: { publicKey: string; shared: boolean }) {
  const [state, setState] = useState<'load' | 'none' | 'ios' | 'denied' | 'off' | 'on'>('load'), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  useEffect(() => {
    (async () => {
      if (!publicKey || shared) return setState('none');
      if (!('PushManager' in window)) return setState(/iPhone|iPad/.test(navigator.userAgent) ? 'ios' : 'none');
      if (Notification.permission === 'denied') return setState('denied');
      const r = await navigator.serviceWorker.getRegistration();
      setState((await r?.pushManager.getSubscription()) ? 'on' : 'off');
    })();
  }, [publicKey, shared]);
  const toggle = async () => {
    setBusy(true); setError('');
    try {
      if (state === 'on') {
        const s = await (await navigator.serviceWorker.ready).pushManager.getSubscription();
        if (s) { await api('me/push/remove', { endpoint: s.endpoint }); await s.unsubscribe(); }
        setState('off');
      } else {
        if ((await Notification.requestPermission()) !== 'granted') { setState('denied'); return; }
        await navigator.serviceWorker.register('/sw.js');
        const s = await (await navigator.serviceWorker.ready).pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes(publicKey) });
        await api('me/push', s.toJSON()); setState('on');
      }
    } catch (e: any) { setError(`เปิดไม่สำเร็จ: ${e.message}`); } finally { setBusy(false); }
  };
  if (state === 'load' || state === 'none') return null;
  return <section className="card stack"><div><h2>แจ้งเตือนบนเครื่องนี้</h2><p className="small muted">{state === 'ios' ? 'บน iPhone ให้กดแชร์ แล้วเลือก "เพิ่มไปยังหน้าจอโฮม" ก่อน จากนั้นเปิดแอปจากหน้าจอโฮมเพื่อเปิดแจ้งเตือน'
    : state === 'denied' ? 'เบราว์เซอร์ปิดกั้นการแจ้งเตือนของเว็บนี้ เปิดได้ในตั้งค่าเว็บไซต์' : 'เวรด่วน คำขอที่รอคุณ และผลอนุมัติ เปิดหรือปิดได้ทุกเมื่อ'}</p></div>
    {(state === 'on' || state === 'off') && <button className="btn" disabled={busy} onClick={toggle}>{state === 'on' ? 'ปิดแจ้งเตือน' : 'เปิดแจ้งเตือน'}</button>}{error && <p role="alert" className="note bad">{error}</p>}</section>;
}
