-- Phase 13: count "Fill remaining semesters" (value_ms = solve time in the browser).
alter table public.events drop constraint events_name_check;
alter table public.events add constraint events_name_check check (name in (
  'plan_opened', 'first_plan', 'plan_edited', 'share_created', 'shared_opened', 'pdf_printed', 'signed_in',
  'plan_filled'
));
