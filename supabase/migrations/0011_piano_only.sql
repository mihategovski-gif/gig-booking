-- Scope change 2026-12-02: the artist offers piano only (plan section 1).
--
-- 0001 seeded two acts, 'dj' and 'piano'. This removes the 'dj' act so the
-- acts table holds one active act, 'piano'. The table and booking_acts stay,
-- so another act can be added later through settings.
--
-- Before this was written the owner's database had no booking_acts,
-- gallery_items, reviews or enquiries referring to 'dj' (counted 2026-12-02).
-- The guard below still refuses to run if any booking includes the act, so a
-- booking's history is never changed by this migration: the delete would fail
-- on the foreign key anyway (booking_acts.act_id ... on delete restrict), but
-- with a less clear message.
--
-- Dependants handled here:
--   - booking_acts: must have no 'dj' rows (guard), nothing deleted.
--   - gallery_items.act_id: 'on delete set null' clears it; done explicitly
--     first so the intent is visible.
--   - enquiries.act_ids (a text array, no foreign key): 'dj' is removed from
--     the array; the enquiry itself is kept.
--   - reviews reach acts only through booking_acts, covered by the guard.
--
-- Safe for the previous version of the code during a deploy: it reads the
-- active acts from this table and never names 'dj' itself.

do $$
begin
  if exists (select 1 from booking_acts where act_id = 'dj') then
    raise exception 'Some bookings include the act dj. Remove the act from them by hand before applying 0011_piano_only.sql.';
  end if;
end;
$$;

update gallery_items set act_id = null where act_id = 'dj';

update enquiries set act_ids = array_remove(act_ids, 'dj') where 'dj' = any (act_ids);

delete from acts where id = 'dj';

-- piano becomes the first (and only) act in settings order.
update acts set sort_order = 1 where id = 'piano';
