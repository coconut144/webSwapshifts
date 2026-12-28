import 'server-only';
import { Pool, types, type PoolClient } from 'pg';

types.setTypeParser(1082, (v) => v); // date เก็บเป็นข้อความ YYYY-MM-DD ไม่ให้เพี้ยนตามเขตเวลา
types.setTypeParser(1182 as any, (v) => v.slice(1, -1).split(',').filter(Boolean)); // date[]
types.setTypeParser(1700, Number);
types.setTypeParser(20, Number);

const g = globalThis as { __pool?: Pool };
function pool() {
  if (!process.env.DATABASE_URL) throw new Error('ยังไม่ได้ตั้ง DATABASE_URL');
  return (g.__pool ??= new Pool({ connectionString: process.env.DATABASE_URL, max: Number(process.env.DB_POOL_MAX ?? 10) }));
}

export type Row = Record<string, any>;
export type Query = <T extends Row = Row>(sql: string, v?: unknown[]) => Promise<T[]>;

async function transaction<T>(setup: (c: PoolClient) => Promise<unknown>, fn: (q: Query) => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const c = await pool().connect();
    try {
      await c.query('begin');
      await setup(c);
      const r = await fn(async (sql, v = []) => (await c.query(sql, v)).rows as any);
      await c.query('commit');
      return r;
    } catch (e: any) {
      await c.query('rollback').catch(() => {});
      if ((e.code === '40P01' || e.code === '40001') && attempt < 3) continue; // deadlock: ลองใหม่
      throw e;
    } finally { c.release(); }
  }
}

/** ทำงานในนามผู้ใช้ ผ่าน RLS ทุกคำสั่ง ใช้อันนี้เป็นหลัก */
export const asUser = <T>(userId: string, fn: (q: Query) => Promise<T>) =>
  transaction(async (c) => {
    await c.query(`select set_config('app.user_id', $1, true)`, [userId]);
    await c.query('set local role app_user');
  }, fn);

/** ข้าม RLS ใช้เฉพาะล็อกอิน เซสชัน งานตามเวลา และหน้าตรวจเอกสาร */
export const asSystem = <T>(fn: (q: Query) => Promise<T>) => transaction(async () => {}, fn);

export const callFn = async (userId: string, fn: string, args: unknown[]) =>
  asUser(userId, async (q) => (await q(`select app.${fn}(${args.map((_, i) => `$${i + 1}`).join(', ')}) as r`, args))[0].r);
