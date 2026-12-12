-- Premium bought through Apple, read from RevenueCat (ADR-0028).
-- Kept apart from user_credit_subscriptions: that row's `active` also turns on
-- Cloud sync, which Premium does not include.
create table if not exists public.premium_entitlements (
  user_id    uuid primary key references public.users(id) on delete cascade,
  -- Null means RevenueCat reports no Premium entitlement.
  expires_at timestamptz,
  product_id text,
  updated_at timestamptz not null default now()
);

-- Audit of webhook deliveries. The entitlement itself is always re-read from
-- RevenueCat, so a replayed or out-of-order event cannot change the outcome.
create table if not exists public.revenuecat_events (
  event_id    text primary key,
  type        text not null,
  user_ids    uuid[] not null default '{}',
  received_at timestamptz not null default now()
);

alter table public.premium_entitlements enable row level security;
alter table public.revenuecat_events enable row level security;
