-- ขายเวร: ประกาศแบบอยู่เวรแทนที่ผู้ขายเพิ่มเงินท็อปให้ผู้รับ และกระเป๋าเงินสมมติ
-- เงินทั้งหมดในไฟล์นี้เป็นตัวเลขสมมติ ไม่ต่อกับธนาคารหรือผู้ให้บริการชำระเงิน การถือเงินจริงแทนผู้อื่นต้องมีใบอนุญาต
-- วงจร: ผู้ขายลงนาม = กันเงิน → ขึ้นเวรจริง (หรือผู้ขายกดจ่าย) = จ่ายผู้รับ → ไม่อนุมัติ ยกเลิก หมดเวลา ไม่มาขึ้นเวร = คืนผู้ขาย

alter table app.wards
  add column sell_enabled boolean not null default false,
  add column max_topup int not null default 5000 check (max_topup between 1 and 20000),
  add column monthly_sell_cap int check (monthly_sell_cap between 1 and 31);

-- แยกจาก listings เพราะเห็นได้ไม่เท่ากัน: ทุกคนในหอเห็นราคาเฉพาะตอนยังหาคน หลังจากนั้นเห็นแค่คู่กรณีกับหัวหน้าหอ
create table app.listing_prices (
  listing_id uuid primary key references app.listings on delete cascade,
  amount int not null check (amount between 1 and 20000),
  raise_step int check (raise_step between 1 and 20000),
  raise_hours int check (raise_hours between 1 and 168),
  raise_max int check (raise_max between 1 and 20000),
  next_raise_at timestamptz,
  check (num_nulls(raise_step, raise_hours, raise_max) in (0, 3)),
  check (next_raise_at is null or raise_step is not null)
);

create table app.wallets (
  user_id uuid primary key references app.users,
  balance int not null default 0 check (balance >= 0)
);

create table app.payments (
  id bigint generated always as identity primary key,
  ward_id uuid not null references app.wards,
  listing_id uuid not null references app.listings,
  payer_id uuid not null references app.users,
  payee_id uuid not null references app.users,
  amount int not null check (amount > 0),
  status text not null default 'held' check (status in ('held','paid','refunded')),
  created_at timestamptz not null default now(),
  settled_at timestamptz,
  check (payer_id <> payee_id)
);
create index on app.payments (listing_id, id);
create index on app.payments (ward_id, settled_at);

create table app.wallet_entries (
  id bigint generated always as identity primary key,
  user_id uuid not null references app.users,
  kind text not null check (kind in ('topup','withdraw','hold','receive','refund','clawback','charge')),
  amount int not null check (amount <> 0),
  balance_after int not null check (balance_after >= 0),
  payment_id bigint references app.payments,
  created_at timestamptz not null default now()
);
create index on app.wallet_entries (user_id, id desc);

create trigger audit after insert or update or delete on app.payments for each row execute function app._audit();
create trigger append_only before update or delete on app.wallet_entries for each row execute function app._append_only();
create trigger append_only_truncate before truncate on app.wallet_entries for each statement execute function app._append_only();

------------------------------------------------------------ เงิน
-- คืน false เมื่อยอดไม่พอ โดยไม่เปลี่ยนอะไร
create function app._wallet_add(p_user uuid, p_amount int, p_kind text, p_payment bigint default null) returns boolean
language plpgsql security definer set search_path = app, pg_temp as $$
declare b int;
begin
  insert into wallets (user_id) values (p_user) on conflict do nothing;
  update wallets set balance = balance + p_amount where user_id = p_user and balance + p_amount >= 0 returning balance into b;
  if not found then return false; end if;
  insert into wallet_entries (user_id, kind, amount, balance_after, payment_id) values (p_user, p_kind, p_amount, b, p_payment);
  return true;
end $$;

create function app._baht(n int) returns text language sql immutable as $$ select trim(to_char(n, '999,999')) || ' บาท' $$;

-- กันเงินผู้ขายไว้ตอนลงนาม
create function app._hold(p_listing uuid) returns void
language plpgsql security definer set search_path = app, pg_temp as $$
declare l listings; n int; pid bigint;
begin
  select amount into n from listing_prices where listing_id = p_listing;
  if not found then return; end if;
  select * into l from listings where id = p_listing;
  insert into payments (ward_id, listing_id, payer_id, payee_id, amount) values (l.ward_id, l.id, l.poster_id, l.taker_id, n) returning id into pid;
  if not _wallet_add(l.poster_id, -n, 'hold', pid) then
    perform _fail(422, 'เงินในกระเป๋าไม่พอ ต้องมี ' || _baht(n) || ' เติมเงินก่อนแล้วลงนามใหม่'); end if;
end $$;

-- พาเงินก้อนล่าสุดของประกาศไปที่ paid หรือ refunded กลับทิศได้เมื่อผลการขึ้นเวรถูกแก้ คืน false เมื่ออีกฝ่ายมีเงินไม่พอคืน
create function app._settle(p_listing uuid, p_to text) returns boolean
language plpgsql security definer set search_path = app, pg_temp as $$
declare p payments; lbl text;
begin
  select * into p from payments where listing_id = p_listing order by id desc limit 1 for update;
  if not found or p.status = p_to then return true; end if;
  if p_to = 'paid' then
    if p.status = 'refunded' and not _wallet_add(p.payer_id, -p.amount, 'charge', p.id) then return false; end if;
    perform _wallet_add(p.payee_id, p.amount, 'receive', p.id);
  else
    if p.status = 'paid' and not _wallet_add(p.payee_id, -p.amount, 'clawback', p.id) then return false; end if;
    perform _wallet_add(p.payer_id, p.amount, 'refund', p.id);
  end if;
  update payments set status = p_to, settled_at = now() where id = p.id;
  select _entry_label(roster_entry_id) into lbl from listings where id = p_listing;
  if p_to = 'paid' then
    perform _notify(p.payee_id, 'ได้รับเงินท็อป ' || _baht(p.amount), lbl || ' จาก ' || _name(p.payer_id) || ' (เงินสมมติ)', '/listing/' || p_listing);
    perform _notify(p.payer_id, 'จ่ายเงินท็อป ' || _baht(p.amount) || 'แล้ว', lbl || ' ให้ ' || _name(p.payee_id) || ' (เงินสมมติ)', '/listing/' || p_listing);
  else
    perform _notify(p.payer_id, 'คืนเงินท็อป ' || _baht(p.amount) || ' เข้ากระเป๋าแล้ว', lbl || ' (เงินสมมติ)', '/listing/' || p_listing);
    if p.status = 'paid' then
      perform _notify(p.payee_id, 'หักเงินท็อป ' || _baht(p.amount) || ' คืนผู้ขาย', lbl || ' (เงินสมมติ)', '/listing/' || p_listing); end if;
  end if;
  return true;
end $$;

-- สถานะประกาศเปลี่ยนทางไหนก็ตาม (ถอนตัว ไม่อนุมัติ หมดเวลา ตารางถูกแก้ สมาชิกพ้นสภาพ) เงินต้องตามเสมอ จึงผูกกับตาราง ไม่ผูกกับปุ่ม
create function app._listing_money() returns trigger
language plpgsql security definer set search_path = app, pg_temp as $$
begin
  if new.status = 'pending_approval' and old.status = 'matched' then
    perform _hold(new.id);
  elsif new.status in ('open','rejected','cancelled','expired')
     -- ไม่รับรองย้อนหลังแต่ผู้รับขึ้นเวรไปแล้ว: ปล่อยให้ผลการขึ้นเวรจริงตัดสิน
     or (new.status = 'reversed' and not exists (select 1 from roster_entries where listing_id = new.id and is_active)) then
    if not _settle(new.id, 'refunded') then
      perform _fail(422, 'ผู้รับมีเงินในกระเป๋าไม่พอคืนเงินท็อป ให้ผู้รับเติมเงินก่อนแล้วลองใหม่'); end if;
    if new.status = 'open' then
      update listing_prices set next_raise_at = now() + make_interval(hours => raise_hours) where listing_id = new.id and amount < raise_max; end if;
  end if;
  return null;
end $$;
create trigger money after update of status on app.listings for each row when (old.status is distinct from new.status) execute function app._listing_money();

-- เวรหนึ่งผลัดอาจถูกขายต่อหลายทอด ไล่ย้อนทุกทอดที่ยังมีผล
-- ขึ้นเวรจริง: จ่ายทุกทอด / ไม่มา: คืนเฉพาะทอดที่คนขาดเวรเป็นผู้รับ ทอดก่อนหน้าส่งต่อหน้าที่โดยหัวหน้าอนุมัติแล้ว จึงจ่ายตามปกติ
create function app._settle_entry(p_entry uuid, p_worked boolean) returns void
language plpgsql security definer set search_path = app, pg_temp as $$
declare r record; who uuid; duty text;
begin
  select user_id into who from roster_entries where id = p_entry;
  duty := _entry_label(p_entry);
  for r in with recursive c as (
      select e.id, e.replaces_id, e.listing_id from roster_entries e where e.id = p_entry
      union all select e.id, e.replaces_id, e.listing_id from roster_entries e join c on e.id = c.replaces_id)
    select distinct l.id, l.taker_id, l.ward_id from c join listings l on l.id = c.listing_id
    where l.kind = 'cover' and l.status in ('approved','provisional','cancel_requested','reversed')
      and exists (select 1 from payments p where p.listing_id = l.id) loop
    if not _settle(r.id, case when p_worked or r.taker_id <> who then 'paid' else 'refunded' end) then
      perform _notify_heads(r.ward_id, 'ย้ายเงินท็อปตามผลการขึ้นเวรไม่ได้', duty || ' เงินในกระเป๋าไม่พอ (เงินสมมติ)', '/listing/' || r.id);
    end if;
  end loop;
end $$;

create function app._duty_money() returns trigger
language plpgsql security definer set search_path = app, pg_temp as $$
begin perform _settle_entry(new.id, new.duty_status = 'worked'); return null; end $$;
create trigger money after update of duty_status on app.roster_entries for each row
  when (new.is_active and old.duty_status is distinct from new.duty_status and new.duty_status <> 'scheduled') execute function app._duty_money();

-- เหมือนเดิม แต่เพิ่มสองอย่าง: เอาเวรที่รับซื้อออกจากตารางแล้วคืนเงิน และแก้แค่หัวหน้าเวรไม่ทำให้สายการขายขาด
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
      if c is null then perform _settle_entry(e.id, false); else prev := prev || jsonb_build_object(e.code, e.id); end if;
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

------------------------------------------------------------ คำสั่งของผู้ใช้
create function app.wallet_move(p_kind text, p_amount int, p_key text) returns jsonb
language plpgsql security definer set search_path = app, pg_temp as $$
declare r jsonb; w wards; b int;
begin
  r := _idem_begin(p_key); if r is not null then return r; end if;
  select x.* into w from wards x join users u on u.ward_id = x.id where u.id = uid() and u.status = 'active';
  if not found then perform _fail(403, 'คุณไม่มีสิทธิ์ทำรายการนี้'); end if;
  if p_kind not in ('topup','withdraw') then perform _fail(422, 'ประเภทรายการไม่ถูกต้อง'); end if;
  if p_amount is null or p_amount not between 1 and 20000 then perform _fail(422, 'ใส่จำนวนเงิน 1–20,000 บาท'); end if;
  if p_kind = 'topup' then
    if not w.sell_enabled then perform _fail(422, 'หอนี้ยังไม่เปิดให้ขายเวร'); end if;
    select balance into b from wallets where user_id = uid() for update;
    if coalesce(b, 0) + p_amount > 100000 then perform _fail(422, 'กระเป๋าเก็บได้ไม่เกิน 100,000 บาท'); end if;
  end if;
  if not _wallet_add(uid(), case p_kind when 'topup' then p_amount else -p_amount end, p_kind) then perform _fail(422, 'เงินในกระเป๋าไม่พอ'); end if;
  return _idem_end(p_key, (select jsonb_build_object('balance', balance) from wallets where user_id = uid()));
end $$;

create function app._check_price(w app.wards, p_amount int, p_step int, p_hours int, p_max int) returns void
language plpgsql as $$
begin
  if not w.sell_enabled then perform app._fail(422, 'หอนี้ยังไม่เปิดให้ขายเวร'); end if;
  if p_amount is null or p_amount < 1 then perform app._fail(422, 'ใส่จำนวนเงินท็อป'); end if;
  if greatest(p_amount, p_max) > w.max_topup then perform app._fail(422, 'หอนี้ให้เงินท็อปได้ไม่เกิน ' || app._baht(w.max_topup)); end if;
  if num_nulls(p_step, p_hours, p_max) not in (0, 3) then perform app._fail(422, 'ใส่การเพิ่มเงินอัตโนมัติให้ครบ'); end if;
  if p_step < 1 or p_hours not between 1 and 168 then perform app._fail(422, 'การเพิ่มเงินอัตโนมัติไม่ถูกต้อง'); end if;
  if p_max <= p_amount then perform app._fail(422, 'เงินสูงสุดต้องมากกว่าเงินเริ่มต้น'); end if;
end $$;

-- ขายเวร = ลงประกาศอยู่เวรแทน + เงินท็อป
create function app.sell_shift(p_entry uuid, p_reason text, p_amount int, p_step int, p_hours int, p_max int, p_key text) returns jsonb
language plpgsql security definer set search_path = app, pg_temp as $$
declare r jsonb; e roster_entries; w wards; n int;
begin
  r := _idem_begin(p_key); if r is not null then return r; end if;
  select * into e from roster_entries where id = p_entry and user_id = uid();
  if not found then perform _fail(404, 'ไม่พบเวรนี้ในตารางของคุณ'); end if;
  select * into w from wards where id = e.ward_id;
  perform _check_price(w, p_amount, p_step, p_hours, p_max);
  if w.monthly_sell_cap is not null then
    perform _lock_users(array[uid()]);
    select count(*) into n from listings l join listing_prices p on p.listing_id = l.id join roster_entries x on x.id = l.roster_entry_id
    where l.poster_id = uid() and month_of(x.duty_date) = month_of(e.duty_date)
      and l.status in ('open','matched','pending_approval','provisional','approved','cancel_requested');
    if n >= w.monthly_sell_cap then perform _fail(422, 'เดือนนั้นคุณขายครบ ' || w.monthly_sell_cap || ' เวรตามที่หอกำหนดแล้ว'); end if;
  end if;
  r := publish_listing(p_entry, 'cover', p_reason, null, p_key);
  insert into listing_prices values ((r ->> 'id')::uuid, p_amount, p_step, p_hours, p_max, now() + make_interval(hours => p_hours));
  update notifications set title = replace(title, 'หาคนอยู่แทน ', 'ขาย'), body = 'เงินท็อป ' || _baht(p_amount) || ' แตะเพื่อดูรายละเอียด'
  where push_status = 'queued' and created_at = now() and url = '/listing/' || (r ->> 'id');
  return r;
end $$;

create function app.change_price(p_listing uuid, p_amount int) returns jsonb
language plpgsql security definer set search_path = app, pg_temp as $$
declare l listings; w wards;
begin
  l := _get_listing(p_listing);
  if l.poster_id <> uid() then perform _fail(403, 'เฉพาะผู้ขายทำได้'); end if;
  if l.status <> 'open' or l.kind <> 'cover' then perform _fail(409, 'มีผู้รับแล้ว เปลี่ยนเงินท็อปไม่ได้'); end if;
  if not exists (select 1 from listing_prices where listing_id = l.id) then perform _fail(422, 'ประกาศนี้ไม่มีเงินท็อป'); end if;
  select * into w from wards where id = l.ward_id;
  perform _check_price(w, p_amount, null, null, null);
  -- ตั้งราคาเองแล้วถึงหรือเกินเพดานเดิม = หยุดเพิ่มอัตโนมัติ
  update listing_prices set amount = p_amount, next_raise_at = case when p_amount < raise_max then now() + make_interval(hours => raise_hours) end where listing_id = l.id;
  return jsonb_build_object('id', l.id, 'amount', p_amount);
end $$;

-- ผู้รับยืนยันราคาที่เห็นบนจอ กันราคาเปลี่ยนระหว่างกด
create function app.accept_priced(p_listing uuid, p_offered uuid, p_price int, p_key text) returns jsonb
language plpgsql security definer set search_path = app, pg_temp as $$
declare r jsonb; l listings; n int;
begin
  r := _idem_begin(p_key); if r is not null then return r; end if;
  l := _get_listing(p_listing);
  if l.status = 'open' then
    select amount into n from listing_prices where listing_id = l.id;
    if n is distinct from p_price then perform _fail(409, 'เงินท็อปเปลี่ยนเป็น ' || coalesce(_baht(n), 'ไม่มี') || ' ตรวจแล้วกดรับใหม่'); end if;
  end if;
  return accept_listing(p_listing, p_offered, p_key);
end $$;

-- ผู้ขายจ่ายทันทีโดยไม่รอผลการขึ้นเวร
create function app.pay_now(p_listing uuid) returns jsonb
language plpgsql security definer set search_path = app, pg_temp as $$
declare l listings; st text;
begin
  l := _get_listing(p_listing);
  if l.poster_id <> uid() then perform _fail(403, 'เฉพาะผู้ขายจ่ายเงินได้'); end if;
  if l.status <> 'approved' then perform _fail(409, 'จ่ายได้หลังหัวหน้าหออนุมัติแล้วเท่านั้น'); end if;
  select status into st from payments where listing_id = l.id order by id desc limit 1;
  if st is distinct from 'held' then perform _fail(409, 'รายการนี้จ่ายหรือคืนเงินไปแล้ว'); end if;
  perform _settle(l.id, 'paid');
  return jsonb_build_object('id', l.id, 'status', 'paid');
end $$;

-- ช่วงราคาอ้างอิงของหอ 90 วันล่าสุด แสดงเมื่อมีอย่างน้อย 5 รายการจากผู้ขายอย่างน้อย 3 คน กันการเดาว่าใครจ่ายเท่าไร
create function app.price_hints()
returns table (shift_template_id uuid, holiday boolean, lo int, hi int, n int)
language sql stable security definer set search_path = app, pg_temp as $$
  select x.shift_template_id, x.holiday, (round(percentile_cont(0.25) within group (order by x.amount) / 50) * 50)::int,
         (round(percentile_cont(0.75) within group (order by x.amount) / 50) * 50)::int, count(*)::int
  from (select e.shift_template_id, exists (select 1 from holidays h join wards w on w.hospital_id = h.hospital_id where w.id = p.ward_id and h.day = e.duty_date) holiday, p.amount, p.payer_id
        from payments p join listings l on l.id = p.listing_id join roster_entries e on e.id = l.roster_entry_id
        where p.status = 'paid' and p.settled_at > now() - interval '90 days' and is_member(p.ward_id)) x
  group by 1, 2 having count(*) >= 5 and count(distinct x.payer_id) >= 3
$$;

-- เรียกโดยเซิร์ฟเวอร์ทุกนาที พร้อม run_due
create function app._raise_prices() returns int
language plpgsql security definer set search_path = app, pg_temp as $$
declare n int;
begin
  update listing_prices p set amount = greatest(p.amount, least(p.amount + p.raise_step, p.raise_max, w.max_topup)),
    next_raise_at = case when p.amount + p.raise_step < least(p.raise_max, w.max_topup) then now() + make_interval(hours => p.raise_hours) end
  from listings l join wards w on w.id = l.ward_id
  where l.id = p.listing_id and l.status = 'open' and l.starts_at > now() and p.next_raise_at <= now();
  get diagnostics n = row_count;
  return n;
end $$;

create or replace function app.save_ward(p_ward uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = app, pg_temp as $$
begin
  perform _require_role(p_ward, array['ward_head']);
  if p ? 'night_rule' and p ->> 'night_rule' <> (select night_rule from wards where id = p_ward)
     and exists (select 1 from roster_entries where ward_id = p_ward) then
    perform _fail(422, 'มีตารางเวรอยู่แล้ว เปลี่ยนวิธีนับวันของเวรดึกไม่ได้'); end if;
  update wards set
    allow_double_shift = coalesce((p ->> 'allow_double_shift')::boolean, allow_double_shift),
    min_notice_hours = coalesce((p ->> 'min_notice_hours')::int, min_notice_hours),
    sign_timeout_hours = coalesce((p ->> 'sign_timeout_hours')::int, sign_timeout_hours),
    provisional_days = coalesce((p ->> 'provisional_days')::int, provisional_days),
    min_senior = coalesce((p ->> 'min_senior')::int, min_senior),
    monthly_shift_cap = case when p ? 'monthly_shift_cap' then nullif(p ->> 'monthly_shift_cap', '')::int else monthly_shift_cap end,
    night_rule = coalesce(p ->> 'night_rule', night_rule),
    blocked_employment_types = case when p ? 'blocked_employment_types'
      then array(select jsonb_array_elements_text(p -> 'blocked_employment_types')) else blocked_employment_types end,
    sell_enabled = coalesce((p ->> 'sell_enabled')::boolean, sell_enabled),
    max_topup = coalesce((p ->> 'max_topup')::int, max_topup),
    monthly_sell_cap = case when p ? 'monthly_sell_cap' then nullif(p ->> 'monthly_sell_cap', '')::int else monthly_sell_cap end
  where id = p_ward;
  return '{"ok":true}';
end $$;

------------------------------------------------------------ สิทธิ์
revoke all on all functions in schema app from public;
grant execute on function app.wallet_move(text, int, text), app.sell_shift(uuid, text, int, int, int, int, text), app.change_price(uuid, int),
  app.accept_priced(uuid, uuid, int, text), app.pay_now(uuid), app.price_hints() to app_user;

revoke all on app.listing_prices, app.wallets, app.payments, app.wallet_entries from public;
grant select on app.listing_prices, app.wallets, app.payments, app.wallet_entries to app_user;
alter table app.listing_prices enable row level security;
alter table app.wallets enable row level security;
alter table app.payments enable row level security;
alter table app.wallet_entries enable row level security;
create policy r on app.listing_prices for select to app_user using (exists (
  select 1 from app.listings l where l.id = listing_id
    and (l.status = 'open' or app.uid() in (l.poster_id, l.taker_id) or app.has_role(l.ward_id, array['ward_head']))));
create policy r on app.wallets for select to app_user using (user_id = app.uid());
create policy r on app.wallet_entries for select to app_user using (user_id = app.uid());
create policy r on app.payments for select to app_user using (app.uid() in (payer_id, payee_id) or app.has_role(ward_id, array['ward_head']));
-- หัวหน้าหอต้องเห็นเวรที่ผู้รับจองไว้กับรายการอื่นด้วย ไม่อย่างนั้นแถบเวลาพักในหน้าอนุมัติจะบอกว่าพักมากกว่าจริง
create policy head on app.shift_holds for select to app_user using (exists (
  select 1 from app.listings l where l.id = listing_id and app.has_role(l.ward_id, array['ward_head'])));
