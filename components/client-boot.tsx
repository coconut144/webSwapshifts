'use client';
import { useEffect } from 'react';

/** เก็บตารางเวรของตัวเองไว้ดูตอนเน็ตหลุด เครื่องส่วนกลางไม่เก็บอะไรเลย */
export function ClientBoot({ shared, uid }: { shared: boolean; uid: string }) {
  useEffect(() => {
    if (shared) {
      localStorage.removeItem('roster');
      let last = Date.now();
      const touch = () => { last = Date.now(); };
      const t = setInterval(() => { if (Date.now() - last > 10 * 60_000) fetch('/api/auth/logout', { method: 'POST' }).finally(() => { location.href = '/login?idle=1'; }); }, 15_000);
      addEventListener('pointerdown', touch); addEventListener('keydown', touch);
      return () => { clearInterval(t); removeEventListener('pointerdown', touch); removeEventListener('keydown', touch); };
    }
    if ('serviceWorker' in navigator && process.env.NODE_ENV === 'production') navigator.serviceWorker.register('/sw.js').catch(() => {});
    const save = () => fetch('/api/me/roster').then((r) => (r.ok ? r.json() : null)).then((j) => j && localStorage.setItem('roster', JSON.stringify({ ...j, uid }))).catch(() => {});
    save();
    addEventListener('online', save);
    return () => removeEventListener('online', save);
  }, [shared, uid]);
  return null;
}
