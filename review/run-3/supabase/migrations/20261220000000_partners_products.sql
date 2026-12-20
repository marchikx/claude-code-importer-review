-- Partners, their users, and their product catalogs.

create table public.partners (
  id         uuid primary key default gen_random_uuid(),
  name       text not null check (btrim(name) <> ''),
  country    text not null check (country in ('FR', 'CH', 'BE')),
  created_at timestamptz not null default now()
);

-- Links a Supabase auth user to the partner they work for (one partner per user).
create table public.partner_members (
  user_id    uuid primary key references auth.users (id) on delete cascade,
  partner_id uuid not null references public.partners (id) on delete cascade,
  created_at timestamptz not null default now()
);

create index partner_members_partner_id_idx on public.partner_members (partner_id);

create table public.products (
  id         bigint generated always as identity primary key,
  partner_id uuid not null references public.partners (id) on delete cascade,
  -- Always stored as a 14-digit GTIN (EAN-8/UPC-12/EAN-13 left-padded with zeros),
  -- so the same barcode always compares equal. Text, because leading zeros matter.
  gtin       text not null check (gtin ~ '^\d{14}$'),
  name       text not null check (btrim(name) <> ''),
  price      numeric(12, 2) not null check (price >= 0),
  currency   text not null check (currency in ('EUR', 'CHF')),
  url        text not null check (url ~* '^https?://'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (partner_id, gtin)
);

-- Barcode lookups across all partners.
create index products_gtin_idx on public.products (gtin);

create function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create trigger products_set_updated_at
  before update on public.products
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- Row level security
-- ---------------------------------------------------------------------------

alter table public.partners        enable row level security;
alter table public.partner_members enable row level security;
alter table public.products        enable row level security;

-- Explicit privileges, so access does not depend on project defaults.
-- anon gets nothing; partners and memberships are managed with the service role only.
revoke all on public.partners, public.partner_members, public.products from anon, authenticated;
grant select on public.partners, public.partner_members to authenticated;
grant select, insert, update, delete on public.products to authenticated;
grant all on public.partners, public.partner_members, public.products to service_role;

create policy "Users read their own membership"
  on public.partner_members for select to authenticated
  using (user_id = (select auth.uid()));

create policy "Members read their own partner"
  on public.partners for select to authenticated
  using (
    id in (
      select partner_id from public.partner_members
      where user_id = (select auth.uid())
    )
  );

-- "using" covers select/update/delete, "with check" covers insert/update,
-- so a row can neither be touched in nor moved to another partner.
create policy "Members manage their own partner's products"
  on public.products for all to authenticated
  using (
    partner_id in (
      select partner_id from public.partner_members
      where user_id = (select auth.uid())
    )
  )
  with check (
    partner_id in (
      select partner_id from public.partner_members
      where user_id = (select auth.uid())
    )
  );
