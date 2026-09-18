-- ===========================================================================
-- Supabase schema for the finance dashboard.
--
-- Run this once in the Supabase SQL editor (Dashboard → SQL Editor → New
-- query → paste → Run). Until you do, the app stores everything in the
-- browser and never calls Supabase.
--
-- Every row is scoped to the signed-in user and Row Level Security is on, so
-- the publishable key in js/supabase.config.js cannot read anyone's ledger.
-- That key is meant to be public; RLS is what protects the data.
-- ===========================================================================

create table if not exists public.fd_transactions (
  id              text primary key,
  user_id         uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  dedupe_key      text        not null,
  tx_date         date        not null,
  description     text        not null,
  merchant        text,
  amount          numeric(14,2) not null,
  raw_category    text,
  tx_type         text,
  account         text,
  source          text,
  kind            text        check (kind in ('income', 'spending', 'transfer')),
  category        text,
  is_card_payment boolean     not null default false,
  created_at      timestamptz not null default now()
);

create unique index if not exists fd_transactions_user_dedupe
  on public.fd_transactions (user_id, dedupe_key);

create index if not exists fd_transactions_user_date
  on public.fd_transactions (user_id, tx_date desc);

create table if not exists public.fd_exclusions (
  transaction_id text        not null,
  user_id        uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  created_at     timestamptz not null default now(),
  primary key (user_id, transaction_id)
);

-- --------------------------------------------------------------------- RLS

alter table public.fd_transactions enable row level security;
alter table public.fd_exclusions  enable row level security;

drop policy if exists "own transactions" on public.fd_transactions;
create policy "own transactions" on public.fd_transactions
  for all
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

drop policy if exists "own exclusions" on public.fd_exclusions;
create policy "own exclusions" on public.fd_exclusions
  for all
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

-- The app talks to PostgREST as the signed-in user; anon gets nothing.
grant usage on schema public to authenticated;
grant select, insert, update, delete on public.fd_transactions to authenticated;
grant select, insert, update, delete on public.fd_exclusions  to authenticated;
