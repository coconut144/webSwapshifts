-- กฎลำดับเวรและชั่วโมงทำงาน (task-shift-sequence-rules.md 21 ธ.ค. 2569) และยกเลิกการขายเวรกับกระเป๋าเงินสมมติ
-- ทุกกฎคำนวณจากช่วงเวลาจริงของเวร (period) ไม่ใช่ตัวอักษรในช่อง
-- รหัส: N-xx = ประกาศสภาการพยาบาล ทุกหอเหมือนกัน / W-xx = กฎของหอ ตั้งค่าได้ / Rxx = เงื่อนไขของระบบ ปรับไม่ได้

------------------------------------------------------------ 1. ยกเลิกการขายเวรและเงิน (เหลือแลกเวรและหาคนแทนแบบไม่มีเงิน)
drop trigger if exists money on app.listings;
drop trigger if exists money on app.roster_entries;
do $$
declare f text;
begin
  for f in select p.oid::regprocedure::text from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'app' and p.proname = any(array['_listing_money','_duty_money','_settle_entry','_settle','_hold','_wallet_add','_baht',
             'wallet_move','_check_price','sell_shift','change_price','accept_priced','pay_now','price_hints','_raise_prices','_direct_payment',
             'send_slip','confirm_payment','save_policy','_log_rules','save_ward_rules']) loop
    execute 'drop function ' || f || ' cascade';
  end loop;
end $$;
drop table app.payment_slips, app.wallet_entries, app.payments, app.wallets, app.listing_prices cascade;

-- เหมือน 004 แต่ไม่มีเรื่องเงินแล้ว: เอาเวรออกจากตาราง = ปิดประกาศ, แก้แค่หัวหน้าเวรคงสายการแลกไว้
create or replace function app._set_day(p_ward uuid, p_user uuid, p_date date, p_codes jsonb, p_source text, p_status text default 'scheduled') returns boolean
language plpgsql security definer set search_path = app, pg_temp as $$
declare w wards; e record; t shift_templates; c jsonb; changed boolean := false; keep text[] := '{}'; prev jsonb := '{}';
begin
  select * into w from wards where id = p_ward;
  for e in select r.*, st.code from roster_entries r join shift_templates st on st.id = r.shift_template_id
           where r.ward_id = p_ward and r.user_id = p_user and r.duty_date = p_date and r.is_active loop
    c := null;
    select x into c from jsonb_array_elements(p_codes) x where x ->> 'code' = e.code;
    if c is not null and coalesce((c ->> 'incharge')::boolean, false) = e.is_incharge then
      keep := keep || e.code;
    else
      perform _cancel_for_entry(e.id, 'roster_changed');
      update roster_entries set is_active = false where id = e.id;
      if c is not null then prev := prev || jsonb_build_object(e.code, e.id); end if;
      changed := true;
    end if;
  end loop;
  for c in select x from jsonb_array_elements(p_codes) x loop
    if c ->> 'code' = any(keep) then continue; end if;
    select * into t from shift_templates where ward_id = p_ward and code = c ->> 'code' and is_active;
    if not found then perform _fail(422, 'ไม่รู้จักรหัสผลัด "' || (c ->> 'code') || '"'); end if;
    begin
      insert into roster_entries (ward_id, user_id, duty_date, shift_template_id, period, is_incharge, source, duty_status, replaces_id, created_by)
      values (p_ward, p_user, p_date, t.id, _shift_period(t, p_date, w.night_rule), coalesce((c ->> 'incharge')::boolean, false), p_source, p_status, (prev ->> t.code)::uuid, uid());
    exception when exclusion_violation then
      perform _fail(422, _name(p_user) || ' วันที่ ' || _th_date(p_date) || ': เวร' || t.name || 'ชนกับเวรอื่น');
    end;
    changed := true;
  end loop;
  return changed;
end $$;

------------------------------------------------------------ 2. นโยบายระดับประเทศและกฎของหอ
create table app.national_policies (
  id uuid primary key default gen_random_uuid(),
  effective_from date not null unique,
  max_hours_day numeric(4,1) not null default 12,
  max_hours_week numeric(5,1) not null default 52,
  min_rest_hours numeric(4,1) not null default 11,
  max_ot_hours numeric(4,1) not null default 4,
  max_12h_days int not null default 3,
  severity text not null check (severity in ('warn','override','block')),
  source_note text not null,
  created_at timestamptz not null default now()
);
insert into app.national_policies (effective_from, severity, source_note) values
  ('2026-03-11', 'warn', 'ประกาศสภาการพยาบาล พ.ศ. 2569 ช่วงเลื่อนบังคับใช้'),
  ('2027-03-16', 'block', 'ประกาศสภาการพยาบาล ฉบับที่ 2 พ.ศ. 2569 วันบังคับใช้ ตรวจฉบับราชกิจจานุเบกษาล่าสุด');

-- ก่อนบังคับใช้ หอยกระดับเกณฑ์ระดับประเทศเป็น override หรือ block เองได้
alter table app.wards add column national_level text not null default 'warn' check (national_level in ('warn','override','block'));

create table app.ward_shift_rules (
  ward_id uuid not null references app.wards on delete cascade,
  rule_code text not null check (rule_code ~ '^W-(0[1-9]|1[0-6])$'),
  enabled boolean not null default true,
  severity text not null check (severity in ('info','warn','override','block')),
  params jsonb not null default '{}',
  updated_by uuid references app.users,
  updated_at timestamptz not null default now(),
  primary key (ward_id, rule_code)
);
create trigger audit after insert or update or delete on app.ward_shift_rules for each row execute function app._audit();

create function app._seed_shift_rules(p_ward uuid) returns void
language sql security definer set search_path = app, pg_temp as $$
  insert into ward_shift_rules (ward_id, rule_code, enabled, severity, params)
  select p_ward, c, e, s, p::jsonb from (values
    ('W-01', true, 'block', '{}'), ('W-02', true, 'override', '{"under_hours": 11}'), ('W-03', true, 'block', '{"hours": 24}'),
    ('W-04', true, 'warn', '{}'), ('W-05', true, 'override', '{"max_nights": 3}'), ('W-06', true, 'override', '{"min_run": 2, "free_days": 1}'),
    ('W-07', true, 'override', '{"max_days": 6}'), ('W-08', true, 'warn', '{"min_off": 8}'), ('W-09', true, 'warn', '{"max_doubles": 4}'),
    ('W-10', false, 'warn', '{"max_shifts": null}'), ('W-11', true, 'block', '{}'), ('W-12', true, 'override', '{"max_nights": 2}'),
    ('W-13', true, 'block', '{}'), ('W-14', true, 'override', '{"min_senior": 1}'), ('W-15', true, 'block', '{}'), ('W-16', true, 'block', '{}')) v(c, e, s, p)
  on conflict do nothing
$$;
create function app._ward_rules_trigger() returns trigger language plpgsql security definer set search_path = app, pg_temp as
$$ begin perform _seed_shift_rules(new.id); return null; end $$;
create trigger shift_rules after insert on app.wards for each row execute function app._ward_rules_trigger();

-- ค่าเดิมของแต่ละหอย้ายมาเป็นกฎ
select app._seed_shift_rules(id) from app.wards;
update app.ward_shift_rules r set enabled = w.allow_double_shift from app.wards w where w.id = r.ward_id and r.rule_code = 'W-04';
update app.ward_shift_rules r set enabled = true, params = jsonb_build_object('max_shifts', w.monthly_shift_cap) from app.wards w where w.id = r.ward_id and r.rule_code = 'W-10' and w.monthly_shift_cap is not null;
update app.ward_shift_rules r set enabled = w.orient_night_cap is not null, params = jsonb_build_object('max_nights', coalesce(w.orient_night_cap, 2)) from app.wards w where w.id = r.ward_id and r.rule_code = 'W-12';
update app.ward_shift_rules r set enabled = w.min_senior > 0, params = jsonb_build_object('min_senior', greatest(w.min_senior, 1)) from app.wards w where w.id = r.ward_id and r.rule_code = 'W-14';

alter table app.wards drop column allow_double_shift, drop column min_senior, drop column monthly_shift_cap, drop column orient_night_cap, drop column max_run_hours,
  drop column pay_mode, drop column sell_enabled, drop column max_topup, drop column monthly_sell_cap;
drop table app.work_hour_policies cascade;

create function app._rule_cfg(p_ward uuid) returns jsonb
language sql stable security definer set search_path = app, pg_temp as $$
  select jsonb_build_object(
    'nl', (select national_level from wards where id = p_ward),
    'rules', coalesce((select jsonb_object_agg(rule_code, jsonb_build_object('on', enabled, 'lv', severity, 'p', params)) from ward_shift_rules where ward_id = p_ward), '{}'),
    'pols', coalesce((select jsonb_agg(jsonb_build_object('from', effective_from, 'day', max_hours_day, 'week', max_hours_week, 'rest', min_rest_hours,
      'ot', max_ot_hours, 'd12', max_12h_days, 'sev', severity) order by effective_from) from national_policies), '[]'))
$$;

------------------------------------------------------------ 3. แกนกลางของกฎ: รับชุดเวร (รวมเวรที่จองไว้) กับเวรเป้าหมาย คืนรายการที่ผิด
create type app.slot as (id uuid, period tstzrange, code text, cat text, hours numeric, moved boolean, d date);

create function app._rank(l text) returns int language sql immutable as
$$ select case l when 'info' then 0 when 'warn' then 1 when 'override' then 2 when 'block' then 3 else -1 end $$;
create function app._lvl_max(a text, b text) returns text language sql immutable as
$$ select case when app._rank(a) >= app._rank(b) then a else b end $$;
create function app._hrs(i interval) returns numeric language sql immutable as
$$ select trim_scale(round((extract(epoch from i) / 3600)::numeric, 1)) $$;
create function app._bkk(t timestamptz) returns date language sql immutable as
$$ select (t at time zone 'Asia/Bangkok')::date $$;

-- เวรของคนหนึ่งในช่วงวันที่ รวมเวรที่จองไว้ระหว่างรออนุมัติ (B-01) ยกเว้นเวรใน p_skip และการจองของรายการ p_listing
create function app._slots(p_user uuid, p_lo date, p_hi date, p_skip uuid[], p_listing uuid, p_holds boolean default true) returns app.slot[]
language sql stable security definer set search_path = app, pg_temp as $$
  select coalesce(array_agg(x), '{}') from (
    select row(e.id, e.period, t.code, t.pay_category, _hrs(upper(e.period) - lower(e.period)), e.source in ('swap','cover'), _bkk(lower(e.period)))::app.slot x
    from roster_entries e join shift_templates t on t.id = e.shift_template_id
    where e.user_id = p_user and e.is_active and e.duty_date between p_lo and p_hi and e.id <> all(array_remove(p_skip, null))
    union all
    select row(r.id, h.period, t.code, t.pay_category, _hrs(upper(h.period) - lower(h.period)), true, _bkk(lower(h.period)))::app.slot
    from shift_holds h join listings l on l.id = h.listing_id
      join roster_entries r on r.id = case when h.user_id = l.taker_id then l.roster_entry_id else l.offered_entry_id end
      join shift_templates t on t.id = r.shift_template_id
    where p_holds and h.user_id = p_user and h.listing_id is distinct from p_listing and h.duty_date between p_lo and p_hi) z
$$;

create function app._seq_hit(p_code text, p_level text, p_short text, p_msg text, p_seq text default null) returns jsonb language sql immutable as
$$ select app._rule(p_code, p_level, p_short, p_msg) || case when p_seq is null then '{}'::jsonb else jsonb_build_object('seq', p_seq) end $$;

-- p_audit = ตรวจทั้งเดือน: รายงานแต่ละเรื่องครั้งเดียวที่เวรปลายทาง ไม่ซ้ำทั้งสองฝั่ง
create function app._seq_rules(p_all app.slot[], p_t app.slot, p_cfg jsonb, p_orient boolean, p_audit boolean default false) returns jsonb
language plpgsql stable set search_path = app, pg_temp as $$
declare
  out jsonb := '[]'; s slot[]; n int; ti int; b0 int; b1 int; i int; j int; k int; cnt int; r int;
  lo timestamptz; hi timestamptz; hrs numeric; one numeric; g numeric; mx numeric; pol jsonb; nl text; w jsonb; lv text;
  m date; dates date[]; nightpair boolean := false; night8 boolean; x slot; y slot; tday date := p_t.d; wlo timestamptz;
begin
  select v into pol from jsonb_array_elements(p_cfg -> 'pols') v where (v ->> 'from')::date <= tday order by (v ->> 'from')::date desc limit 1;
  if pol is not null then nl := case when pol ->> 'sev' = 'block' then 'block' else _lvl_max(pol ->> 'sev', coalesce(p_cfg ->> 'nl', 'warn')) end; end if;
  select array_agg(z order by lower(z.period), upper(z.period)) into s from unnest(p_all || p_t) z;
  n := cardinality(s);
  for i in 1..n loop if (s[i]).id = p_t.id and (s[i]).period = p_t.period then ti := i; end if; end loop;

  -- W-16 เวลาทับกัน ห้ามเสมอ
  for i in 1..n loop
    if i <> ti and (s[i]).period && p_t.period then
      out := out || _seq_hit('W-16', 'block', 'เวลาทับ', 'เวลาทับกับเวร ' || (s[i]).code || ' ' || _th_date((s[i]).d) || ' ของคุณ' || case when (s[i]).moved then 'ที่รับไว้แล้ว' else '' end);
    end if;
  end loop;

  -- บล็อกทำงานต่อเนื่อง: เวรที่ห่างกันไม่ถึง 1 นาทีนับเป็นช่วงเดียว
  b0 := ti; while b0 > 1 and upper((s[b0 - 1]).period) >= lower((s[b0]).period) - interval '1 minute' loop b0 := b0 - 1; end loop;
  b1 := ti; while b1 < n and lower((s[b1 + 1]).period) <= upper((s[b1]).period) + interval '1 minute' loop b1 := b1 + 1; end loop;
  lo := lower((s[b0]).period); hi := lo; one := 0;
  for i in b0..b1 loop hi := greatest(hi, upper((s[i]).period)); one := greatest(one, (s[i]).hours); end loop;
  hrs := _hrs(hi - lo); cnt := b1 - b0 + 1;
  for i in b0..b1 - 1 loop if (s[i]).cat = 'night' and (s[i + 1]).cat = 'day' and ti in (i, i + 1) then nightpair := true; end if; end loop;

  ---------------------------------------------------------------- ระดับประเทศ
  if pol is not null then
    if hrs > (pol ->> 'day')::numeric and (not p_audit or ti = b1) then
      out := out || _seq_hit('N-01', nl, 'ต่อเนื่อง ' || hrs || ' ชม.', 'ทำงานต่อเนื่อง ' || hrs || ' ชม. เกินเกณฑ์ ' || trim_scale((pol ->> 'day')::numeric) || ' ชม./วัน');
    end if;
    if cnt > 1 and hrs - one > (pol ->> 'ot')::numeric and (not p_audit or ti = b1) then
      out := out || _seq_hit('N-04', nl, 'เกินเวร ' || (hrs - one) || ' ชม.', 'ทำงานเกินเวรปกติ ' || (hrs - one) || ' ชม. ในครั้งเดียว เกินเกณฑ์ ' || trim_scale((pol ->> 'ot')::numeric) || ' ชม.');
    end if;
    if b0 > 1 then
      g := _hrs(lower((s[b0]).period) - upper((s[b0 - 1]).period));
      if g < (pol ->> 'rest')::numeric and (not p_audit or ti = b0) then
        out := out || _seq_hit('N-03', nl, 'พัก ' || g || ' ชม.', 'พักก่อนเวรเพียง ' || g || ' ชม. น้อยกว่า ' || trim_scale((pol ->> 'rest')::numeric) || ' ชม.');
      end if;
    end if;
    if b1 < n and not p_audit then
      g := _hrs(lower((s[b1 + 1]).period) - hi);
      if g < (pol ->> 'rest')::numeric then
        out := out || _seq_hit('N-03', nl, 'พัก ' || g || ' ชม.', 'พักหลังเวรเพียง ' || g || ' ชม. น้อยกว่า ' || trim_scale((pol ->> 'rest')::numeric) || ' ชม.');
      end if;
    end if;
    -- ชั่วโมงรวม 7 วันแบบเลื่อน ทุกหน้าต่าง 168 ชม. ที่มีเวรเป้าหมายอยู่
    mx := 0;
    for i in 1..n loop
      if lower((s[i]).period) <= lower(p_t.period) and lower((s[i]).period) > lower(p_t.period) - interval '7 days' then
        wlo := lower((s[i]).period); g := 0;
        for j in 1..n loop
          if (s[j]).period && tstzrange(wlo, wlo + interval '7 days') then
            g := g + extract(epoch from upper((s[j]).period * tstzrange(wlo, wlo + interval '7 days')) - lower((s[j]).period * tstzrange(wlo, wlo + interval '7 days'))) / 3600;
          end if;
        end loop;
        mx := greatest(mx, g);
      end if;
    end loop;
    mx := trim_scale(round(mx, 1));
    if mx > (pol ->> 'week')::numeric then
      out := out || _seq_hit('N-02', nl, mx || ' ชม./7 วัน', 'ชั่วโมงรวม 7 วันจะเป็น ' || mx || ' ชม. เกินเกณฑ์ ' || trim_scale((pol ->> 'week')::numeric) || ' ชม.');
    end if;
    -- เวร 12 ชม. ติดกันกี่วัน
    if p_t.hours >= 12 then
      select array_agg(distinct z.d) into dates from unnest(s) z where z.hours >= 12;
      r := 1; while (tday - r) = any(dates) loop r := r + 1; end loop;
      if not p_audit then k := 1; while (tday + k) = any(dates) loop r := r + 1; k := k + 1; end loop; end if;
      if r > (pol ->> 'd12')::int then
        out := out || _seq_hit('N-05', nl, '12 ชม. ' || r || ' วัน', 'เวร 12 ชม. ติดกัน ' || r || ' วัน เกิน ' || (pol ->> 'd12') || ' วันในสัปดาห์');
      end if;
    end if;
  end if;

  ---------------------------------------------------------------- กฎของหอ
  -- W-01 ดึกต่อเช้า
  w := p_cfg -> 'rules' -> 'W-01';
  if (w ->> 'on')::boolean then
    for i in b0..b1 - 1 loop
      if (s[i]).cat = 'night' and (s[i + 1]).cat = 'day' and (case when p_audit then i + 1 = ti else ti in (i, i + 1) end) then
        out := out || _seq_hit('W-01', w ->> 'lv', 'ดึกต่อเช้า', 'ดึกต่อเช้าไม่ได้ตามกฎของหอ', 'S3');
      end if;
    end loop;
  end if;
  -- W-02 บ่ายต่อเช้า
  w := p_cfg -> 'rules' -> 'W-02';
  if (w ->> 'on')::boolean then
    for i in greatest(ti - 1, 1)..case when p_audit then ti - 1 else least(ti, n - 1) end loop
      x := s[i]; y := s[i + 1];
      g := _hrs(lower(y.period) - upper(x.period));
      if x.cat = 'evening' and y.cat = 'day' and g > 0 and g < coalesce((w -> 'p' ->> 'under_hours')::numeric, 11) then
        out := out || _seq_hit('W-02', w ->> 'lv', 'บ่ายต่อเช้า', 'ลงบ่าย ' || to_char(upper(x.period) at time zone 'Asia/Bangkok', 'HH24:MI') || ' แล้วขึ้นเช้า ' || to_char(lower(y.period) at time zone 'Asia/Bangkok', 'HH24:MI') || ' พักเพียง ' || g || ' ชม.', 'S4');
      end if;
    end loop;
  end if;
  -- W-03 ควง 24 ชม. / W-04 ควง 16 ชม.
  w := p_cfg -> 'rules' -> 'W-03';
  if (w ->> 'on')::boolean and hrs >= coalesce((w -> 'p' ->> 'hours')::numeric, 24) and (not p_audit or ti = b1) then
    out := out || _seq_hit('W-03', w ->> 'lv', 'ต่อเนื่อง ' || hrs || ' ชม.', 'ทำงานต่อเนื่อง ' || hrs || ' ชม.', case when cnt >= 3 then 'S9' else 'S8' end);
  elsif cnt > 1 and not (nightpair and (p_cfg -> 'rules' -> 'W-01' ->> 'on')::boolean) and (not p_audit or ti = b1) then
    w := p_cfg -> 'rules' -> 'W-04';
    out := out || _seq_hit('W-04', case when (w ->> 'on')::boolean then w ->> 'lv' else 'block' end, 'ควง ' || hrs || ' ชม.',
      case when (w ->> 'on')::boolean then 'เป็นเวรควง ทำงานต่อเนื่อง ' || hrs || ' ชม.' else 'หอไม่อนุญาตให้ควงเวร (ต่อเนื่อง ' || hrs || ' ชม.)' end,
      case when (s[b0]).cat = 'day' then 'S1' when (s[b0]).cat = 'evening' then 'S2' end);
  end if;
  -- W-11 ปฐมนิเทศห้ามควง
  w := p_cfg -> 'rules' -> 'W-11';
  if p_orient and cnt > 1 and (w ->> 'on')::boolean and (not p_audit or ti = b1) then
    out := out || _seq_hit('W-11', w ->> 'lv', 'ปฐมนิเทศควง', 'พยาบาลช่วงปฐมนิเทศขึ้นเวรควงไม่ได้');
  end if;

  -- เวรดึก 8 ชม. ติดกัน (เวรกลางคืน 12 ชม. ใช้ N-05 แทน)
  night8 := p_t.cat = 'night' and p_t.hours < 12;
  select array_agg(distinct z.d) into dates from unnest(s) z where z.cat = 'night' and z.hours < 12;
  w := p_cfg -> 'rules' -> 'W-05';
  if night8 and (w ->> 'on')::boolean then
    r := 1; while (tday - r) = any(dates) loop r := r + 1; end loop;
    if not p_audit then k := 1; while (tday + k) = any(dates) loop r := r + 1; k := k + 1; end loop; end if;
    if r > coalesce((w -> 'p' ->> 'max_nights')::int, 3) then
      out := out || _seq_hit('W-05', w ->> 'lv', 'ดึกคืนที่ ' || r, 'จะเป็นเวรดึกคืนที่ ' || r || ' ติดกัน (หอกำหนดไม่เกิน ' || coalesce(w -> 'p' ->> 'max_nights', '3') || ')', 'S7');
    end if;
  end if;
  -- W-06 หลังดึกชุดหนึ่ง (ตั้งแต่ min_run คืน) ต้องมีวันหยุดเต็มวัน
  w := p_cfg -> 'rules' -> 'W-06';
  if (w ->> 'on')::boolean then
    for i in greatest(ti - 1, 1)..case when p_audit then ti - 1 else least(ti, n - 1) end loop
      x := s[i]; y := s[i + 1];
      if x.cat = 'night' and x.hours < 12 and not (y.cat = 'night' and y.hours < 12) and x.id in (p_t.id, (s[ti - 1]).id) then
        r := 1; while (x.d - r) = any(dates) loop r := r + 1; end loop;
        if r >= coalesce((w -> 'p' ->> 'min_run')::int, 2)
           and _bkk(lower(y.period)) - _bkk(upper(x.period) - interval '1 microsecond') - 1 < coalesce((w -> 'p' ->> 'free_days')::int, 1) then
          out := out || _seq_hit('W-06', w ->> 'lv', 'พักหลังดึก ' || _hrs(lower(y.period) - upper(x.period)) || ' ชม.',
            'หลังเวรดึกชุดนี้พักเพียง ' || _hrs(lower(y.period) - upper(x.period)) || ' ชม. ไม่มีวันหยุดเต็มวัน (หอกำหนดอย่างน้อย ' || coalesce(w -> 'p' ->> 'free_days', '1') || ' วัน)', 'S10');
        end if;
      end if;
    end loop;
  end if;
  -- W-07 ทำงานติดกันกี่วัน
  select array_agg(distinct z.d) into dates from unnest(s) z;
  w := p_cfg -> 'rules' -> 'W-07';
  if (w ->> 'on')::boolean then
    r := 1; while (tday - r) = any(dates) loop r := r + 1; end loop;
    if not p_audit then k := 1; while (tday + k) = any(dates) loop r := r + 1; k := k + 1; end loop; end if;
    if r > coalesce((w -> 'p' ->> 'max_days')::int, 6) then
      out := out || _seq_hit('W-07', w ->> 'lv', 'ติดกัน ' || r || ' วัน', 'จะทำงานติดกัน ' || r || ' วัน (หอกำหนดไม่เกิน ' || coalesce(w -> 'p' ->> 'max_days', '6') || ')');
    end if;
  end if;
  -- รายเดือน: วันหยุด เวรควง จำนวนเวร (ตรวจทั้งเดือนรายงานที่เวรสุดท้ายของเดือน)
  m := date_trunc('month', tday)::date;
  if not p_audit or not exists (select 1 from unnest(s) z where date_trunc('month', z.d) = m and lower(z.period) > lower(p_t.period)) then
    w := p_cfg -> 'rules' -> 'W-08';
    if (w ->> 'on')::boolean then
      r := extract(day from (m + interval '1 month - 1 day'))::int - (select count(distinct z.d) from unnest(s) z where date_trunc('month', z.d) = m);
      if r < coalesce((w -> 'p' ->> 'min_off')::int, 8) then
        out := out || _seq_hit('W-08', w ->> 'lv', 'หยุด ' || r || ' วัน/เดือน', 'เดือนนี้จะเหลือวันหยุด ' || r || ' วัน (หอกำหนดอย่างน้อย ' || coalesce(w -> 'p' ->> 'min_off', '8') || ')');
      end if;
    end if;
    w := p_cfg -> 'rules' -> 'W-09';
    if (w ->> 'on')::boolean then
      r := 0; i := 1;
      while i <= n loop
        j := i; while j < n and lower((s[j + 1]).period) <= upper((s[j]).period) + interval '1 minute' loop j := j + 1; end loop;
        if j > i and date_trunc('month', (s[i]).d) = m then r := r + 1; end if;
        i := j + 1;
      end loop;
      if r > coalesce((w -> 'p' ->> 'max_doubles')::int, 4) then
        out := out || _seq_hit('W-09', w ->> 'lv', 'ควง ' || r || ' ครั้ง/เดือน', 'เดือนนี้จะควงเวร ' || r || ' ครั้ง (หอกำหนดไม่เกิน ' || coalesce(w -> 'p' ->> 'max_doubles', '4') || ')');
      end if;
    end if;
    w := p_cfg -> 'rules' -> 'W-10';
    if (w ->> 'on')::boolean and (w -> 'p' ->> 'max_shifts') is not null then
      r := (select count(*) from unnest(s) z where date_trunc('month', z.d) = m);
      if r > (w -> 'p' ->> 'max_shifts')::int then
        out := out || _seq_hit('W-10', w ->> 'lv', r || ' เวร/เดือน', 'เดือนนี้จะมี ' || r || ' เวร เกินเพดาน ' || (w -> 'p' ->> 'max_shifts') || ' เวร');
      end if;
    end if;
  end if;
  -- W-12 ปฐมนิเทศรับเวรดึกจากคนอื่นต่อสัปดาห์
  w := p_cfg -> 'rules' -> 'W-12';
  if p_orient and night8 and p_t.moved and (w ->> 'on')::boolean then
    r := (select count(*) from unnest(s) z where z.moved and z.cat = 'night' and z.hours < 12 and date_trunc('week', z.d) = date_trunc('week', tday));
    if r > coalesce((w -> 'p' ->> 'max_nights')::int, 2) then
      out := out || _seq_hit('W-12', w ->> 'lv', 'ดึกจากคนอื่น ' || r, 'สัปดาห์นี้รับเวรดึกจากการโอนแล้ว ' || (r - 1) || ' ครั้ง เวรนี้เป็นครั้งที่ ' || r || ' (หอกำหนดไม่เกิน ' || coalesce(w -> 'p' ->> 'max_nights', '2') || ')');
    end if;
  end if;
  return out;
end $$;

------------------------------------------------------------ 4. ตัวตรวจที่ทุกจุดเรียก (กระดาน กดรับ ลงนาม อนุมัติ แจ้งเตือน)
create or replace function app._check_rules(p_user uuid, p_entry uuid, p_give uuid, p_listing uuid) returns jsonb
language plpgsql stable security definer set search_path = app, pg_temp as $$
declare e roster_entries; u users; owner users; w wards; t shift_templates; out jsonb := '[]'; cfg jsonb; mentor text; n int; rule jsonb;
begin
  select * into strict e from roster_entries where id = p_entry;
  select * into strict u from users where id = p_user;
  select * into strict owner from users where id = e.user_id;
  select * into strict w from wards where id = e.ward_id;
  select * into strict t from shift_templates where id = e.shift_template_id;
  cfg := _rule_cfg(w.id);

  if u.status <> 'active' or u.ward_id <> e.ward_id then return jsonb_build_array(_rule('R08', 'block', 'คนละหอ', 'รับได้เฉพาะคนในหอเดียวกัน')); end if;
  if not u.takes_shifts then return jsonb_build_array(_rule('R08', 'block', 'ไม่ขึ้นเวร', 'บัญชีนี้ไม่ได้ขึ้นเวรในหอ')); end if;
  if _is_head(u.id, w.id) and not exists (select 1 from listings l where l.id = p_listing and u.id in (l.poster_id, l.taker_id)) then
    if not w.allow_head_take then out := out || _rule('R14', 'block', 'ผู้อนุมัติ', 'คุณเป็นผู้อนุมัติของหอนี้');
    elsif not exists (select 1 from users x where x.ward_id = w.id and x.status = 'active' and x.id <> u.id and _is_head(x.id, w.id)) then
      out := out || _rule('R14', 'block', 'ผู้อนุมัติ', 'ยังไม่มีผู้รักษาการอนุมัติแทนคุณ'); end if;
  end if;
  if lower(e.period) <= now() then out := out || _rule('R09', 'block', 'เริ่มแล้ว', 'เวรนี้เริ่มไปแล้ว'); end if;
  if _month_locked(e.ward_id, e.duty_date) then out := out || _rule('R13', 'block', 'ล็อกแล้ว', 'ตารางเดือนนี้ล็อกแล้ว'); end if;
  if u.position <> owner.position then out := out || _rule('R12', 'block', 'คนละตำแหน่ง', 'ตำแหน่งไม่ตรงกัน จึงขึ้นแทนกันไม่ได้'); end if;
  if u.employment_type = any(w.blocked_employment_types) then out := out || _rule('R12', 'block', 'ประเภทจ้าง', 'หอนี้ไม่ให้ประเภทการจ้างนี้รับเวรเพิ่ม');
  elsif u.employment_type <> owner.employment_type then out := out || _rule('R12', 'info', 'ต่างประเภทจ้าง', 'ประเภทการจ้างต่างกัน ยอดเบิกรวมของหออาจเปลี่ยน'); end if;
  if w.is_specialty and not exists (select 1 from user_competencies where user_id = u.id and ward_id = w.id) then
    out := out || _rule('R05', 'block', 'competency', 'ยังไม่ผ่าน competency ของหอนี้'); end if;

  -- W-13 หัวหน้าเวร
  rule := cfg -> 'rules' -> 'W-13';
  if e.is_incharge and (not u.can_be_incharge or u.is_orientation) and (rule ->> 'on')::boolean then
    out := out || _seq_hit('W-13', rule ->> 'lv', 'หัวหน้าเวร', 'เวรหัวหน้าเวรต้องให้ผู้มีคุณสมบัติหัวหน้าเวรรับ'); end if;
  -- ปฐมนิเทศต้องมีพี่เลี้ยงในผลัด
  if u.is_orientation and not e.is_incharge then
    select coalesce(x.nickname, x.full_name) into mentor from roster_entries r join users x on x.id = r.user_id
    where r.ward_id = e.ward_id and r.is_active and r.id <> e.id and r.id is distinct from p_give and r.user_id <> u.id and r.period && e.period
      and x.position = u.position and not x.is_orientation and (x.is_senior or x.can_be_incharge) order by r.is_incharge desc, x.employee_no limit 1;
    out := out || case when mentor is null then _rule('R11', 'block', 'ไม่มีพี่เลี้ยง', 'อยู่ในช่วงปฐมนิเทศ และผลัดนี้ไม่มีพี่เลี้ยง')
                       else _rule('R11', 'warn', 'ปฐมนิเทศ', 'อยู่ในช่วงปฐมนิเทศ พี่เลี้ยงในผลัดคือ ' || mentor) end;
  end if;
  -- W-15 วันลา
  rule := cfg -> 'rules' -> 'W-15';
  if (rule ->> 'on')::boolean and exists (select 1 from leave_records l where l.user_id = u.id and l.deleted_at is null and e.period &&
       tstzrange(l.starts_on::timestamp at time zone 'Asia/Bangkok', (l.ends_on + 1)::timestamp at time zone 'Asia/Bangkok')) then
    out := out || _seq_hit('W-15', rule ->> 'lv', 'ตรงวันลา', 'ตรงกับวันลาที่อนุมัติแล้ว'); end if;
  -- W-14 อาวุโสในผลัด: ตรวจเมื่อการเปลี่ยนตัวทำให้อาวุโสลดลง
  rule := cfg -> 'rules' -> 'W-14';
  if (rule ->> 'on')::boolean and owner.is_senior and not u.is_senior then
    select count(*) into n from roster_entries r join users x on x.id = r.user_id
    where r.ward_id = e.ward_id and r.is_active and r.duty_date = e.duty_date and r.shift_template_id = e.shift_template_id and r.id <> e.id and x.is_senior;
    if n < coalesce((rule -> 'p' ->> 'min_senior')::int, 1) then
      out := out || _seq_hit('W-14', rule ->> 'lv', 'อาวุโสเหลือ ' || n, 'ผลัดนี้จะเหลือพยาบาลอาวุโส ' || n || ' คน ต่ำกว่าที่หอกำหนด ' || (rule -> 'p' ->> 'min_senior') || ' คน');
    end if;
  end if;

  -- กฎลำดับเวรและชั่วโมง: ชุดเวรหลังรับ = เวรปัจจุบัน + เวรที่จองไว้ + เวรนี้ − เวรที่ให้ออกไป
  return out || _seq_rules(
    _slots(u.id, least(date_trunc('month', e.duty_date)::date, e.duty_date - 9), greatest((date_trunc('month', e.duty_date) + interval '1 month')::date, e.duty_date + 9),
           array[e.id, p_give], p_listing),
    row(e.id, e.period, t.code, t.pay_category, _hrs(upper(e.period) - lower(e.period)), true, _bkk(lower(e.period)))::app.slot,
    cfg, u.is_orientation, false);
end $$;

-- ลงนามแล้วตารางอาจเปลี่ยน ตรวจซ้ำก่อนส่งหัวหน้า
create or replace function app.sign_listing(p_listing uuid) returns jsonb
language plpgsql security definer set search_path = app, pg_temp as $$
declare l listings; j jsonb; msg text;
begin
  l := _get_listing(p_listing);
  if l.poster_id <> uid() then perform _fail(403, 'เฉพาะผู้ประกาศลงนามขั้นนี้ได้'); end if;
  if l.status <> 'matched' then perform _fail(409, 'สถานะเปลี่ยนไปแล้ว รีเฟรชแล้วลองใหม่'); end if;
  perform _lock_users(array[l.poster_id, l.taker_id]);
  j := rules_for_listing(l.id);
  msg := coalesce(_first_block(j -> 'taker'), _first_block(j -> 'poster'));
  if msg is not null then perform _fail(422, 'ลงนามไม่ได้: ' || msg, j::text); end if;
  update listings set poster_signed_at = now(), sign_deadline = null where id = l.id;
  perform _set_status(l, 'pending_approval', 'both_signed');
  perform _notify_heads(l.ward_id, 'รออนุมัติ: ' || _entry_label(l.roster_entry_id),
    _name(l.poster_id) || ' → ' || _name(l.taker_id), '/listing/' || l.id, l.is_urgent);
  perform _notify(l.taker_id, _name(l.poster_id) || ' ลงนามแล้ว', 'ส่งให้หัวหน้าหออนุมัติแล้ว', '/listing/' || l.id);
  return jsonb_build_object('id', l.id, 'status', 'pending_approval');
end $$;

------------------------------------------------------------ 5. ตรวจตารางทั้งเดือน (นำเข้าและไฮไลต์ในตารางหอ)
create function app.check_roster_month(p_ward uuid, p_month date)
returns table (user_id uuid, entry_id uuid, duty_date date, code text, level text, short text, message text, seq text)
language plpgsql stable security definer set search_path = app, pg_temp as $$
declare cfg jsonb; u record; e record; s slot[]; hits jsonb; h jsonb; m1 date := (p_month + interval '1 month - 1 day')::date; rule jsonb;
begin
  perform _require_role(p_ward, array['ward_head','scheduler']);
  cfg := _rule_cfg(p_ward);
  for u in select x.* from users x where x.ward_id = p_ward and exists (select 1 from roster_entries r where r.user_id = x.id and r.is_active and month_of(r.duty_date) = p_month) loop
    s := _slots(u.id, p_month - 9, m1 + 9, '{}', null, false);
    for e in select r.*, t.code tcode, t.pay_category from roster_entries r join shift_templates t on t.id = r.shift_template_id
             where r.user_id = u.id and r.is_active and month_of(r.duty_date) = p_month order by r.period loop
      hits := _seq_rules(array(select z from unnest(s) z where z.id <> e.id),
        row(e.id, e.period, e.tcode, e.pay_category, _hrs(upper(e.period) - lower(e.period)), e.source in ('swap','cover'), _bkk(lower(e.period)))::app.slot, cfg, u.is_orientation, true);
      -- W-16 ในตารางหลักไม่มีทางเกิด (ฐานข้อมูลกันไว้) ส่วนคู่ที่ทับรายงานครั้งเดียว
      rule := cfg -> 'rules' -> 'W-13';
      if e.is_incharge and (not u.can_be_incharge or u.is_orientation) and (rule ->> 'on')::boolean then
        hits := hits || _seq_hit('W-13', rule ->> 'lv', 'หัวหน้าเวร', 'เวรหัวหน้าเวรต้องให้ผู้มีคุณสมบัติหัวหน้าเวรรับ'); end if;
      rule := cfg -> 'rules' -> 'W-15';
      if (rule ->> 'on')::boolean and exists (select 1 from leave_records l where l.user_id = u.id and l.deleted_at is null and e.duty_date between l.starts_on and l.ends_on) then
        hits := hits || _seq_hit('W-15', rule ->> 'lv', 'ตรงวันลา', 'ตรงกับวันลาที่อนุมัติแล้ว'); end if;
      for h in select x from jsonb_array_elements(hits) x where x ->> 'code' <> 'W-16' loop
        return query select u.id, e.id, e.duty_date, h ->> 'code', h ->> 'level', h ->> 'short', h ->> 'message', h ->> 'seq';
      end loop;
    end loop;
  end loop;
  -- W-14 ทั้งผลัด
  rule := cfg -> 'rules' -> 'W-14';
  if (rule ->> 'on')::boolean then
    return query select null::uuid, null::uuid, r.duty_date, 'W-14'::text, rule ->> 'lv', 'อาวุโส ' || count(*) filter (where x.is_senior),
      'เวร' || t.name || ' ' || _th_date(r.duty_date) || ' มีพยาบาลอาวุโส ' || count(*) filter (where x.is_senior) || ' คน ต่ำกว่าที่หอกำหนด ' || (rule -> 'p' ->> 'min_senior'), null::text
    from roster_entries r join users x on x.id = r.user_id join shift_templates t on t.id = r.shift_template_id
    where r.ward_id = p_ward and r.is_active and month_of(r.duty_date) = p_month and x.position = 'RN'
    group by r.duty_date, t.id, t.name having count(*) filter (where x.is_senior) < coalesce((rule -> 'p' ->> 'min_senior')::int, 1);
  end if;
end $$;

-- ผู้จัดตารางยืนยันนำเข้าตารางที่มีข้อ "ต้องมีเหตุผล" เก็บเหตุผลไว้ในประวัติ
create function app.note_import(p_ward uuid, p_month date, p_reason text, p_codes text[]) returns void
language plpgsql security definer set search_path = app, pg_temp as $$
begin
  perform _require_role(p_ward, array['ward_head','scheduler']);
  insert into audit_log (table_name, row_id, action, new_data, actor_id)
  values ('roster_months', p_ward || ':' || p_month, 'IMPORT_OVERRIDE', jsonb_build_object('ward_id', p_ward, 'month', p_month, 'reason', p_reason, 'codes', p_codes), uid());
end $$;

------------------------------------------------------------ 6. ตั้งค่า
create function app.save_shift_rules(p_ward uuid, p jsonb) returns void
language plpgsql security definer set search_path = app, pg_temp as $$
declare x jsonb; k text; v jsonb;
begin
  perform _require_role(p_ward, array['ward_head']);
  for x in select y from jsonb_array_elements(p) y loop
    if x ->> 'code' = 'W-16' then continue; end if;  -- เวลาทับกันห้ามเสมอ
    if x ->> 'severity' not in ('info','warn','override','block') then perform _fail(422, 'ระดับไม่ถูกต้อง'); end if;
    for k, v in select * from jsonb_each(coalesce(x -> 'params', '{}')) loop
      if v <> 'null'::jsonb and (jsonb_typeof(v) <> 'number' or (v #>> '{}')::numeric not between 0 and 744) then perform _fail(422, 'ค่าของ ' || (x ->> 'code') || ' ไม่ถูกต้อง'); end if;
    end loop;
    update ward_shift_rules set enabled = (x ->> 'enabled')::boolean, severity = x ->> 'severity',
      params = params || (select coalesce(jsonb_object_agg(k2, v2), '{}') from jsonb_each(coalesce(x -> 'params', '{}')) t(k2, v2) where params ? k2),
      updated_by = uid(), updated_at = now()
    where ward_id = p_ward and rule_code = x ->> 'code';
    if not found then perform _fail(422, 'ไม่รู้จักกฎ ' || (x ->> 'code')); end if;
  end loop;
  if exists (select 1 from ward_shift_rules where ward_id = p_ward and rule_code = 'W-10' and enabled and params ->> 'max_shifts' is null) then
    perform _fail(422, 'เปิดเพดานเวรต่อเดือนแล้วต้องใส่จำนวน'); end if;
end $$;

create or replace function app.save_ward(p_ward uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = app, pg_temp as $$
begin
  perform _require_role(p_ward, array['ward_head']);
  if p ? 'night_rule' and p ->> 'night_rule' <> (select night_rule from wards where id = p_ward)
     and exists (select 1 from roster_entries where ward_id = p_ward) then
    perform _fail(422, 'มีตารางเวรอยู่แล้ว เปลี่ยนวิธีนับวันของเวรดึกไม่ได้'); end if;
  update wards set
    min_notice_hours = coalesce((p ->> 'min_notice_hours')::int, min_notice_hours),
    sign_timeout_hours = coalesce((p ->> 'sign_timeout_hours')::int, sign_timeout_hours),
    provisional_days = coalesce((p ->> 'provisional_days')::int, provisional_days),
    night_rule = coalesce(p ->> 'night_rule', night_rule),
    allow_head_take = coalesce((p ->> 'allow_head_take')::boolean, allow_head_take),
    national_level = coalesce(p ->> 'national_level', national_level),
    ot_after_shifts = case when p ? 'ot_after_shifts' then nullif(p ->> 'ot_after_shifts', '')::int else ot_after_shifts end,
    blocked_employment_types = case when p ? 'blocked_employment_types'
      then array(select jsonb_array_elements_text(p -> 'blocked_employment_types')) else blocked_employment_types end
  where id = p_ward;
  return '{"ok":true}';
end $$;

------------------------------------------------------------ 7. บันทึกผลการตรวจ (debug และสถิติ)
create table app.rule_evaluations (
  id bigint generated always as identity primary key,
  ward_id uuid not null references app.wards,
  context text not null check (context in ('board','accept','sign','approve','reject','provisional-approve')),
  listing_id uuid references app.listings on delete cascade,
  user_id uuid references app.users,
  level text not null,
  result jsonb not null,
  created_at timestamptz not null default now()
);
create index on app.rule_evaluations (ward_id, created_at);
insert into app.rule_evaluations (ward_id, context, listing_id, user_id, level, result, created_at)
select ward_id, case when stage in ('accept','sign','approve','provisional-approve') then stage else 'accept' end, listing_id, user_id, 'block',
  jsonb_build_array(jsonb_build_object('code', code, 'level', 'block')), created_at from app.rule_log;
drop table app.rule_log;

-- หาผลตรวจปัจจุบันของรายการโดยไม่ผูกกับผู้ใช้ เรียกจากเซิร์ฟเวอร์เท่านั้น
create function app._log_eval(p_context text, p_listing uuid, p_user uuid, p_result jsonb) returns void
language plpgsql security definer set search_path = app, pg_temp as $$
declare l listings; r jsonb := p_result;
begin
  select * into l from listings where id = p_listing;
  if not found then return; end if;
  if r is null and l.taker_id is not null then
    r := _check_rules(l.taker_id, l.roster_entry_id, l.offered_entry_id, l.id)
      || case when l.offered_entry_id is not null then _check_rules(l.poster_id, l.offered_entry_id, l.roster_entry_id, l.id) else '[]' end;
  end if;
  r := coalesce(jsonb_path_query_array(r, '$.**{0 to 2} ? (exists (@.code))'), '[]');
  insert into rule_evaluations (ward_id, context, listing_id, user_id, level, result)
  values (l.ward_id, p_context, l.id, p_user,
    coalesce((select x ->> 'level' from jsonb_array_elements(r) x order by _rank(x ->> 'level') desc limit 1), 'ok'), r);
end $$;

------------------------------------------------------------ สิทธิ์
revoke all on all functions in schema app from public;
grant execute on function app.check_roster_month(uuid, date), app.note_import(uuid, date, text, text[]), app.save_shift_rules(uuid, jsonb) to app_user;
revoke all on app.national_policies, app.ward_shift_rules, app.rule_evaluations from public;
grant select on app.national_policies, app.ward_shift_rules, app.rule_evaluations to app_user;
alter table app.national_policies enable row level security;
alter table app.ward_shift_rules enable row level security;
alter table app.rule_evaluations enable row level security;
create policy r on app.national_policies for select to app_user using (true);
create policy r on app.ward_shift_rules for select to app_user using (app.is_member(ward_id));
create policy r on app.rule_evaluations for select to app_user using (app.has_role(ward_id, array['ward_head']));
