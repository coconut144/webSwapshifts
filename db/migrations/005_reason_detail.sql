-- รายละเอียดเหตุผลที่ผู้ประกาศพิมพ์เอง แยกจาก listings เพราะอาจเป็นเรื่องส่วนตัว
-- ทั้งหอเห็นแค่ประเภทเหตุผล ส่วนรายละเอียดเห็นเฉพาะคู่ของรายการและผู้อนุมัติ
create table app.listing_notes (
  listing_id uuid primary key references app.listings on delete cascade,
  detail text not null check (length(detail) between 1 and 300)
);

-- เรียกต่อจากการลงประกาศใน transaction เดียวกัน ส่งซ้ำด้วยคีย์เดิมจึงไม่มีผลเพิ่ม
create function app.add_reason_detail(p_listing uuid, p_detail text) returns void
language plpgsql security definer set search_path = app, pg_temp as $$
declare l listings;
begin
  l := _get_listing(p_listing);
  if l.poster_id <> uid() then perform _fail(403, 'เฉพาะผู้ประกาศทำได้'); end if;
  if exists (select 1 from listing_notes where listing_id = l.id) then return; end if;
  if l.status <> 'open' then perform _fail(409, 'ประกาศนี้เดินเรื่องไปแล้ว'); end if;
  insert into listing_notes values (l.id, trim(p_detail));
end $$;

revoke all on function app.add_reason_detail(uuid, text) from public;
grant execute on function app.add_reason_detail(uuid, text) to app_user;
revoke all on app.listing_notes from public;
grant select on app.listing_notes to app_user;
alter table app.listing_notes enable row level security;
create policy r on app.listing_notes for select to app_user using (exists (
  select 1 from app.listings l where l.id = listing_id
    and (app.uid() in (l.poster_id, l.taker_id) or app.has_role(l.ward_id, array['ward_head'])
      or (l.is_urgent and l.status in ('pending_approval', 'provisional') and app.is_incharge_for(l.id)))));
