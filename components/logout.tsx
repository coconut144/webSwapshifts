'use client';
import { api } from '@/lib/client';
export const Logout = () => <button className="btn block" onClick={async () => { localStorage.removeItem('roster'); await api('auth/logout').catch(() => {}); location.href = '/login'; }}>ออกจากระบบ</button>;
