import 'server-only';
import type { Query } from './db';
import { addDays } from './format';
import type { Bar } from '@/components/ui';

export const LISTING = `select l.*, p.nickname poster_nick, p.full_name poster_name, k.nickname taker_nick, k.full_name taker_name,
  e.duty_date, e.is_incharge, t.code, t.name shift_name, t.pay_category tone, lower(e.period) e_start, upper(e.period) e_end,
  o.duty_date o_date, o.is_incharge o_incharge, ot.code o_code, ot.name o_name, ot.pay_category o_tone, lower(o.period) o_start, upper(o.period) o_end,
  ln.detail reason_detail
  from app.listings l join app.users p on p.id = l.poster_id left join app.users k on k.id = l.taker_id
  join app.roster_entries e on e.id = l.roster_entry_id join app.shift_templates t on t.id = e.shift_template_id
  left join app.roster_entries o on o.id = l.offered_entry_id left join app.shift_templates ot on ot.id = o.shift_template_id
  left join app.listing_notes ln on ln.listing_id = l.id`;

/** เวรในตาราง + เวรที่จองไว้ระหว่างรออนุมัติ (ตาม RLS เห็นเฉพาะของตัวเอง ส่วนหัวหน้าหอเห็นทั้งหอ) */
export const shiftsAround = (q: Query, userId: string, date: string, except: (string | null)[] = [], listing?: string) =>
  q(`select e.id, lower(e.period) start, upper(e.period) "end", t.code, t.pay_category tone from app.roster_entries e join app.shift_templates t on t.id = e.shift_template_id
     where e.user_id = $1 and e.is_active and e.duty_date between $2 and $3
     union all select h.id, lower(h.period), upper(h.period), t.code, t.pay_category from app.shift_holds h join app.listings l on l.id = h.listing_id
       join app.roster_entries e on e.id = case when h.user_id = l.taker_id then l.roster_entry_id else l.offered_entry_id end join app.shift_templates t on t.id = e.shift_template_id
     where h.user_id = $1 and h.duty_date between $2 and $3 and not (l.id = any($4)) order by 2`, [userId, addDays(date, -3), addDays(date, 3), listing ? [listing] : []])
    .then((r) => r.filter((x) => !except.includes(x.id)) as unknown as Bar[]);
