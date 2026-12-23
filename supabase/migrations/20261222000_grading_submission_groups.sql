-- Group at-grading cards into submissions, and record what happened to each card
-- when its submission came back. Company, service, dates and open/completed state
-- are all derived from the cards, so this table only holds what cards can't.

create table if not exists public.business_grading_submissions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  business_account_id uuid not null references public.business_accounts(id) on delete cascade,
  name text not null,
  -- The grader's own submission / order number.
  reference text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists business_grading_submissions_account_idx
  on public.business_grading_submissions (business_account_id, created_at desc);

alter table public.business_grading_submissions enable row level security;

drop policy if exists "Members manage grading submissions" on public.business_grading_submissions;
create policy "Members manage grading submissions"
  on public.business_grading_submissions for all
  using (private.is_business_member(business_account_id, auth.uid()))
  with check (private.is_business_member(business_account_id, auth.uid()));

alter table public.collection_items
  add column if not exists grading_submission_id uuid
    references public.business_grading_submissions(id) on delete set null,
  add column if not exists grading_disposition text
    check (grading_disposition is null
      or grading_disposition in ('psa_auction', 'psa_offer', 'vault', 'ship_home')),
  add column if not exists grading_returned_date date;

create index if not exists collection_items_grading_submission_idx
  on public.collection_items (grading_submission_id)
  where grading_submission_id is not null;

-- Existing at-grading cards: one submission per company + service + sent date.
do $$
declare
  g record;
  new_id uuid;
begin
  for g in
    select user_id, business_account_id, grading_submitted_company as co,
           grading_service as svc, grading_sent_date as sent, min(created_at) as first_added
    from public.collection_items
    where item_kind = 'inventory' and status = 'at_grading'
      and grading_submission_id is null and business_account_id is not null
    group by 1, 2, 3, 4, 5
  loop
    insert into public.business_grading_submissions
      (user_id, business_account_id, name, created_at)
    values (
      g.user_id, g.business_account_id,
      coalesce(nullif(concat_ws(' ', g.co, g.svc), ''), 'Submission')
        || coalesce(' · ' || to_char(g.sent, 'Mon FMDD'), ''),
      g.first_added
    )
    returning id into new_id;

    update public.collection_items
    set grading_submission_id = new_id
    where item_kind = 'inventory' and status = 'at_grading'
      and grading_submission_id is null
      and user_id = g.user_id
      and business_account_id = g.business_account_id
      and grading_submitted_company is not distinct from g.co
      and grading_service is not distinct from g.svc
      and grading_sent_date is not distinct from g.sent;
  end loop;
end $$;
