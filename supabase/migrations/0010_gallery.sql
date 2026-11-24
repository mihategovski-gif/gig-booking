-- Milestone 11: gallery of photos and videos (plan section 21).
--
-- The gallery_items table is in 0001 and 0002 opened it to the server's role.
-- Photo files live in the public Storage bucket "gallery" (npm run db:setup).
--
-- 1. settings.gallery_max_upload_mb: the largest photo the artist may upload
--    ("[DEFAULT] 8 MB"). Editable in admin Settings like every other default.
-- 2. settings.video_hosts: which video sites links may point to ("[DEFAULT]
--    YouTube and Vimeo"). Only hosts the site knows how to embed privately can
--    be listed, so the check names them.
-- 3. A published photo must have a caption in both languages, because the
--    caption is also its alt text. The server checks this first; the database
--    refuses it too. Videos may be published without a caption.
-- 4. update_admin_settings is replaced so it saves the two new columns. When
--    the caller does not send them (the previous version of the code, during a
--    deploy) the stored values are kept, as 0006 and 0009 do.
--
-- Same conventions as 0003, 0005 to 0009: SECURITY INVOKER, unqualified names,
-- "set search_path from current". create or replace keeps the existing
-- execute rights (service_role only, set in 0005).

alter table settings
  add column gallery_max_upload_mb integer not null default 8
  check (gallery_max_upload_mb between 1 and 20);

alter table settings
  add column video_hosts text[] not null default '{youtube,vimeo}'
  check (video_hosts <@ array['youtube', 'vimeo']::text[]);

alter table gallery_items
  add constraint gallery_items_published_captions check (
    kind <> 'image'
    or not is_published
    or (btrim(caption_mk) <> '' and btrim(caption_en) <> '')
  );

create or replace function update_admin_settings(p_settings jsonb, p_hours jsonb, p_acts jsonb)
returns void
language plpgsql
set search_path from current
as $$
declare
  v_count integer;
begin
  update settings
     set timezone                 = p_settings->>'timezone',
         slot_step_min            = (p_settings->>'slot_step_min')::integer,
         duration_step_min        = (p_settings->>'duration_step_min')::integer,
         min_hours                = (p_settings->>'min_hours')::numeric,
         max_hours                = (p_settings->>'max_hours')::numeric,
         min_notice_hours         = (p_settings->>'min_notice_hours')::integer,
         horizon_days             = (p_settings->>'horizon_days')::integer,
         pending_expiry_hours     = (p_settings->>'pending_expiry_hours')::integer,
         review_link_days         = (p_settings->>'review_link_days')::integer,
         retention_months         = coalesce((p_settings->>'retention_months')::integer, retention_months),
         enquiry_retention_months = coalesce((p_settings->>'enquiry_retention_months')::integer, enquiry_retention_months),
         gallery_max_upload_mb    = coalesce((p_settings->>'gallery_max_upload_mb')::integer, gallery_max_upload_mb),
         video_hosts              = case
                                      when p_settings ? 'video_hosts'
                                        then array(select jsonb_array_elements_text(p_settings->'video_hosts'))
                                      else video_hosts
                                    end,
         blocking_calendar_ids    = array(select jsonb_array_elements_text(p_settings->'blocking_calendar_ids')),
         gigs_calendar_id         = nullif(p_settings->>'gigs_calendar_id', ''),
         social_links             = p_settings->'social_links',
         service_area             = p_settings->>'service_area',
         updated_at               = now()
   where id;
  get diagnostics v_count = row_count;
  if v_count <> 1 then
    raise exception 'the settings row is missing';
  end if;

  update bookable_hours h
     set opens_at  = (x->>'opens_at')::time,
         closes_at = (x->>'closes_at')::time,
         is_closed = (x->>'is_closed')::boolean
    from jsonb_array_elements(p_hours) as x
   where h.weekday = (x->>'weekday')::smallint;
  get diagnostics v_count = row_count;
  if v_count <> 7 or jsonb_array_length(p_hours) <> 7 then
    raise exception 'bookable hours need exactly one row per weekday';
  end if;

  update acts a
     set name_mk        = x->>'name_mk',
         name_en        = x->>'name_en',
         description_mk = x->>'description_mk',
         description_en = x->>'description_en',
         setup_min      = (x->>'setup_min')::integer,
         teardown_min   = (x->>'teardown_min')::integer,
         is_active      = (x->>'is_active')::boolean,
         sort_order     = (x->>'sort_order')::smallint
    from jsonb_array_elements(p_acts) as x
   where a.id = x->>'id';
  get diagnostics v_count = row_count;
  if v_count <> jsonb_array_length(p_acts) then
    raise exception 'unknown act in settings';
  end if;
end;
$$;
