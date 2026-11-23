-- Milestone 10: enquiries for dates that show no free slot (plan section 23).
--
-- The enquiries table itself is in 0001 and 0002 opened it to the server's
-- role, so storing an enquiry, changing its status and linking it to a gig
-- are single-row writes that need no function.
--
-- 1. settings.enquiry_retention_months: how long closed enquiries are kept
--    (hourly job, task 6, "[DEFAULT] 12 months"). Editable in admin Settings
--    like every other default, separate from retention_months (finished
--    booking requests, task 5).
-- 2. update_admin_settings is replaced so it saves the new column. When the
--    caller does not send it (the previous version of the code, during a
--    deploy) the stored value is kept, as 0006 does for retention_months.
--
-- Same conventions as 0003, 0005 to 0008: SECURITY INVOKER, unqualified names,
-- "set search_path from current". create or replace keeps the existing
-- execute rights (service_role only, set in 0005).

alter table settings
  add column enquiry_retention_months integer not null default 12
  check (enquiry_retention_months between 1 and 120);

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
