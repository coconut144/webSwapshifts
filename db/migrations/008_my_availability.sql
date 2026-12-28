-- เวรของฉัน: วันไหนรับเวรเพิ่มได้ และเวรของตัวเองที่เกินเกณฑ์ ใช้กฎชุดเดียวกับกระดานและการอนุมัติ

-- เวรของฉันในเดือนที่ผิดกฎ (รวมเวรที่รับไว้แต่ยังรออนุมัติเป็นบริบท) รายงานเรื่องละครั้งที่เวรปลายทาง
create function app.my_shift_flags(p_month date)
returns table (entry_id uuid, level text, code text, short text, message text)
language plpgsql stable security definer set search_path = app, pg_temp as $$
declare u users; cfg jsonb; s slot[]; e record; h jsonb; m1 date := (p_month + interval '1 month - 1 day')::date;
begin
  select * into u from users where id = uid() and status = 'active' and takes_shifts;
  if not found then return; end if;
  cfg := _rule_cfg(u.ward_id);
  s := _slots(u.id, p_month - 9, m1 + 9, '{}', null, true);
  for e in select r.id, r.period, r.duty_date, r.source, t.code tcode, t.pay_category from roster_entries r join shift_templates t on t.id = r.shift_template_id
           where r.user_id = u.id and r.is_active and month_of(r.duty_date) = p_month and r.duty_status <> 'absent' loop
    for h in select x from jsonb_array_elements(_seq_rules(array(select z from unnest(s) z where z.id <> e.id),
               row(e.id, e.period, e.tcode, e.pay_category, _hrs(upper(e.period) - lower(e.period)), e.source in ('swap','cover'), _bkk(lower(e.period)))::app.slot,
               cfg, u.is_orientation, true)) x where x ->> 'level' <> 'info' loop
      return query select e.id, h ->> 'level', h ->> 'code', h ->> 'short', h ->> 'message';
    end loop;
    if (cfg -> 'rules' -> 'W-15' ->> 'on')::boolean and exists (select 1 from leave_records l where l.user_id = u.id and l.deleted_at is null and e.duty_date between l.starts_on and l.ends_on) then
      return query select e.id, cfg -> 'rules' -> 'W-15' ->> 'lv', 'W-15'::text, 'ตรงวันลา'::text, 'ตรงกับวันลาที่อนุมัติแล้ว'::text;
    end if;
  end loop;
end $$;

-- ถ้ารับเวรเพิ่มผลัดนั้นในวันนั้น จะผ่านกฎแค่ไหน คำนวณเหมือนกดรับเวรจากคนอื่น
create function app.my_day_options(p_month date)
returns table (day date, code text, level text, short text, message text)
language plpgsql stable security definer set search_path = app, pg_temp as $$
declare u users; w wards; cfg jsonb; s slot[]; d date; t shift_templates; per tstzrange; hits jsonb; top jsonb; m1 date := (p_month + interval '1 month - 1 day')::date;
begin
  select * into u from users where id = uid() and status = 'active' and takes_shifts;
  if not found then return; end if;
  select * into w from wards where id = u.ward_id;
  cfg := _rule_cfg(u.ward_id);
  s := _slots(u.id, p_month - 9, m1 + 9, '{}', null, true);
  for d in select x::date from generate_series(greatest(p_month, today()), m1, interval '1 day') x loop
    for t in select * from shift_templates where ward_id = w.id and is_active order by sort loop
      per := _shift_period(t, d, w.night_rule);
      if lower(per) <= now() then continue; end if;
      hits := _seq_rules(s, row(gen_random_uuid(), per, t.code, t.pay_category, _hrs(upper(per) - lower(per)), true, _bkk(lower(per)))::app.slot, cfg, u.is_orientation, false);
      if (cfg -> 'rules' -> 'W-15' ->> 'on')::boolean and exists (select 1 from leave_records l where l.user_id = u.id and l.deleted_at is null and d between l.starts_on and l.ends_on) then
        hits := hits || _seq_hit('W-15', cfg -> 'rules' -> 'W-15' ->> 'lv', 'ตรงวันลา', 'ตรงกับวันลาที่อนุมัติแล้ว'); end if;
      select x into top from jsonb_array_elements(hits) x where x ->> 'level' <> 'info' order by _rank(x ->> 'level') desc limit 1;
      return query select d, t.code, coalesce(top ->> 'level', 'ok'),
        (select string_agg(distinct x ->> 'short', ' · ') from jsonb_array_elements(hits) x where x ->> 'level' = top ->> 'level'), top ->> 'message';
    end loop;
  end loop;
end $$;

revoke all on function app.my_shift_flags(date), app.my_day_options(date) from public;
grant execute on function app.my_shift_flags(date), app.my_day_options(date) to app_user;
