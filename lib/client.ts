'use client';
import { useRouter } from 'next/navigation';
import { useCallback, useRef, useState, useTransition } from 'react';

export class HttpError extends Error { constructor(public status: number, m: string, public issues?: any) { super(m); } }

export async function api<T = any>(path: string, body: unknown = {}, key?: string): Promise<T> {
  let r: Response;
  try {
    r = await fetch(`/api/${path}`, {
      method: 'POST', body: body instanceof FormData ? body : JSON.stringify(body),
      headers: { ...(body instanceof FormData ? {} : { 'content-type': 'application/json' }), ...(key ? { 'idempotency-key': key } : {}) },
    });
  } catch { throw new HttpError(0, 'ส่งไม่สำเร็จ ยังไม่มีอะไรเปลี่ยนแปลง ตรวจสัญญาณแล้วกดใหม่'); }
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 && !path.startsWith('auth/')) { location.href = '/login'; }
  if (!r.ok) throw new HttpError(r.status, j.error ?? 'ระบบขัดข้อง ลองใหม่อีกครั้ง', j.issues);
  return j;
}

const newKey = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join(''); // randomUUID ใช้ไม่ได้เมื่อเปิดผ่าน IP ที่ไม่ใช่ https

/** ส่งคำสั่งแล้วรีเฟรชหน้า คีย์เดิมถูกใช้ซ้ำเมื่อเน็ตหลุดแล้วกดใหม่ จึงไม่เกิดรายการซ้ำ */
export function useAction() {
  const router = useRouter();
  const key = useRef<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const run = useCallback(async (path: string, body?: unknown, opts: { done?: (r: any) => void; refresh?: boolean } = {}) => {
    setBusy(true); setError(null);
    key.current ??= newKey();
    try {
      const r = await api(path, body, key.current);
      key.current = null;
      opts.done?.(r);
      if (opts.refresh !== false) start(() => router.refresh());
      return r;
    } catch (e: any) {
      if (e.status !== 0) key.current = null;
      setError(e.message);
      if (e.status === 409) start(() => router.refresh());
      return null;
    } finally { setBusy(false); }
  }, [router]);
  return { run, busy: busy || pending, error, setError };
}
