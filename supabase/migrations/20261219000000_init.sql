-- Bank Brief: finance (fin_*) and app-wide (app_*) tables.
-- Server-only access with the secret key. RLS on, no policies, no grants to anon/authenticated.

create table public.fin_plaid_items (
  item_id text primary key,
  institution_id text,
  institution_name text,
  access_token_enc text not null,
  cursor text,
  status text not null default 'ok' check (status in ('ok','login_required','error')),
  error_code text,
  last_synced_at timestamptz,
  created_at timestamptz not null default now(),
  removed_at timestamptz
);
alter table public.fin_plaid_items enable row level security;
revoke all on table public.fin_plaid_items from anon, authenticated;

create table public.fin_accounts (
  id text primary key,
  item_id text references public.fin_plaid_items (item_id),
  name text not null,
  official_name text,
  mask text,
  type text,
  subtype text,
  role text not null default 'other' check (role in ('checking','credit','venmo','other')),
  current_balance numeric(14,2),
  available_balance numeric(14,2),
  iso_currency text,
  balance_as_of timestamptz,
  hidden boolean not null default false
);
alter table public.fin_accounts enable row level security;
revoke all on table public.fin_accounts from anon, authenticated;

create table public.fin_transactions (
  id text primary key,
  account_id text not null,
  source text not null default 'plaid' check (source in ('plaid','csv')),
  date date not null,
  authorized_date date,
  name text,
  merchant_name text,
  original_description text,
  amount numeric(14,2) not null,
  pfc_primary text,
  pfc_detailed text,
  pfc_confidence text,
  pending boolean not null default false,
  pending_transaction_id text,
  counterparty_name text,
  payment_channel text,
  hint_category text,
  updated_at timestamptz not null default now()
);
create index fin_transactions_date on public.fin_transactions (date desc);
create index fin_transactions_account on public.fin_transactions (account_id);
alter table public.fin_transactions enable row level security;
revoke all on table public.fin_transactions from anon, authenticated;

create table public.fin_income_sources (
  id text primary key,
  name text not null,
  payer_key text,
  account_id text,
  amount_min numeric(14,2),
  amount_max numeric(14,2),
  created_at timestamptz not null default now()
);
alter table public.fin_income_sources enable row level security;
revoke all on table public.fin_income_sources from anon, authenticated;

create table public.fin_decisions (
  tx_id text primary key,
  sort_state text check (sort_state in ('income','ignored','linked')),
  user_category text,
  income_source_id text,
  excluded boolean not null default false,
  dup_of text
);
alter table public.fin_decisions enable row level security;
revoke all on table public.fin_decisions from anon, authenticated;

create table public.fin_reimbursements (
  venmo_tx_id text primary key,
  charge_tx_id text not null,
  created_at timestamptz not null default now()
);
create index fin_reimbursements_charge on public.fin_reimbursements (charge_tx_id);
alter table public.fin_reimbursements enable row level security;
revoke all on table public.fin_reimbursements from anon, authenticated;

create table public.fin_csv_review (
  id bigint generated always as identity primary key,
  row jsonb not null,
  candidate_tx_id text,
  created_at timestamptz not null default now(),
  resolved text check (resolved in ('kept','duplicate'))
);
alter table public.fin_csv_review enable row level security;
revoke all on table public.fin_csv_review from anon, authenticated;

create table public.fin_savings_goal (
  id int primary key default 1 check (id = 1),
  name text,
  target numeric(14,2),
  start_date date
);
alter table public.fin_savings_goal enable row level security;
revoke all on table public.fin_savings_goal from anon, authenticated;

create table public.app_state (
  key text primary key,
  value jsonb,
  expires_at timestamptz,
  updated_at timestamptz not null default now()
);
alter table public.app_state enable row level security;
revoke all on table public.app_state from anon, authenticated;

create table public.app_login_attempts (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  ok boolean not null
);
alter table public.app_login_attempts enable row level security;
revoke all on table public.app_login_attempts from anon, authenticated;

-- Atomic lock: succeeds if the key is absent or its lock has expired.
create function public.app_try_lock(p_key text, p_ttl_ms int) returns boolean
language plpgsql security invoker set search_path = public as $$
declare got text;
begin
  insert into public.app_state as s (key, value, expires_at, updated_at)
  values (p_key, 'true'::jsonb, now() + make_interval(secs => p_ttl_ms / 1000.0), now())
  on conflict (key) do update
    set value = 'true'::jsonb,
        expires_at = excluded.expires_at,
        updated_at = now()
    where s.expires_at is null or s.expires_at < now()
  returning s.key into got;
  return got is not null;
end $$;
revoke all on function public.app_try_lock(text, int) from public, anon, authenticated;
