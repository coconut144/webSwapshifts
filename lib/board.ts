import 'server-only';
import type { User } from './auth';
import type { Query } from './db';
import type { Issue } from './labels';
import { LISTING } from './queries';

const short = (xs: Issue[]) => xs.map((x) => (x.short ?? x.message).replace(/ /g, '\u00a0')).join(' · ');

/** ประกาศที่ยังหาคน พร้อมผลว่าฉันรับได้ไหม ใช้ทั้งกระดานเวรและปฏิทินเวรของฉัน */
export async function listingsForMe(q: Query, u: User) {
  const head = u.roles.includes('ward_head');
  const canTake = u.takes_shifts && (!head || (await q('select allow_head_take a from app.wards where id = $1', [u.ward_id]))[0].a as boolean);
  const rows = await q(`with x as (${LISTING} where l.ward_id = $1 and l.status = 'open' and l.starts_at > now())
    select x.*, case when x.poster_id = $2 then null when x.kind = 'cover' then app.rules_for_me(x.id) end issues,
      case when x.poster_id <> $2 and x.kind = 'swap' then (select jsonb_build_object('n', count(*) filter (where not jsonb_path_exists(o.mine || o.theirs, '$[*] ? (@.level == "block")')),
        'clean', count(*) filter (where o.mine || o.theirs = '[]'::jsonb),
        'block', min(o.mine::text) filter (where jsonb_path_exists(o.mine, '$[*] ? (@.level == "block")'))) from app.swap_options(x.id) o) end swap
    from x order by x.is_urgent desc, x.starts_at`, [u.ward_id, u.id]);
  const items = rows.map((r) => {
    const issues = (r.issues ?? []) as Issue[], block = issues.find((i) => i.level === 'block'), warns = issues.filter((i) => i.level !== 'block');
    const mine = r.poster_id === u.id, can = canTake && !mine && (r.kind === 'cover' ? !block : r.swap.n > 0);
    const swapBlock = r.swap?.block ? (JSON.parse(r.swap.block) as Issue[]).find((i) => i.level === 'block')?.message : null;
    const care = can && (r.kind === 'cover' ? warns.length > 0 : r.swap.clean === 0), heavy = warns.some((i) => i.level === 'override');
    const line = mine ? 'ประกาศของคุณ' : !canTake ? 'ยังไม่มีคนรับ' : !can ? `รับไม่ได้: ${block?.message ?? swapBlock ?? 'คุณไม่มีเวรที่แลกกันได้'}`
      : r.kind === 'swap' ? `คุณมี ${r.swap.n} เวรที่แลกได้${care ? ' แต่ทุกเวรมีคำเตือน' : ''}` : heavy ? `รับได้ แต่ต้องให้หัวหน้าพิจารณา: ${short(warns)}` : care ? `รับได้ มีข้อควรระวัง ${warns.length} ข้อ: ${short(warns)}` : 'คุณรับเวรนี้ได้';
    return { ...r, mine, can, care, shown: can || mine || !canTake, line, color: !can ? undefined : heavy ? 'var(--bad)' : care ? 'var(--warn)' : 'var(--ok)' } as any;
  });
  return { rows, items, canTake };
}
