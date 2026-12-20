-- Partners, their users, and their product catalogs.
-- Access model:
--   * service_role (import script, back office) bypasses RLS.
--   * authenticated partner users see and change only their own partner's rows.
--   * anon has no access at all.

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table public.partners (
  id         uuid primary key default gen_random_uuid(),
  name       text not null check (btrim(name) <> ''),
  country    text not null check (country in ('FR', 'CH', 'BE')),
  created_at timestamptz not null default now()
);

-- Links a Supabase Auth user to the partner they act for.
-- Rows are created by us (service_role) when onboarding a partner.
create table public.partner_users (
  user_id    uuid not null references auth.users (id) on delete cascade,
  partner_id uuid not null references public.partners (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, partner_id)
);

create index partner_users_partner_id_idx on public.partner_users (partner_id);

create table public.products (
  id         uuid primary key default gen_random_uuid(),
  partner_id uuid not null references public.partners (id) on delete cascade,
  name       text not null check (btrim(name) <> ''),
  -- Always stored as a 14-digit GTIN (EAN-8 / UPC-A / EAN-13 left-padded with
  -- zeros), so the same barcode matches across partners whatever its format.
  gtin       text not null check (gtin ~ '^[0-9]{14}$'),
  price      numeric(12, 2) not null check (price >= 0),
  currency   text not null check (currency in ('EUR', 'CHF')),
  url        text not null check (url ~* '^https?://'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- One row per barcode per partner; this is the upsert key of the import.
  unique (partner_id, gtin)
);

create index products_gtin_idx on public.products (gtin);

-- ---------------------------------------------------------------------------
-- updated_at maintenance
-- ---------------------------------------------------------------------------

create function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

create trigger products_set_updated_at
  before update on public.products
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- Privileges (explicit, so they do not depend on project default grants)
-- ---------------------------------------------------------------------------

revoke all on public.partners, public.partner_users, public.products
  from anon, authenticated;

grant select on public.partners, public.partner_users to authenticated;
grant select, insert, update, delete on public.products to authenticated;

grant all on public.partners, public.partner_users, public.products
  to service_role;

-- ---------------------------------------------------------------------------
-- Row level security
-- ---------------------------------------------------------------------------

alter table public.partners      enable row level security;
alter table public.partner_users enable row level security;
alter table public.products      enable row level security;

-- A user sees only their own membership rows. No write policies: memberships
-- are managed by service_role only, so a user cannot add themselves to a partner.
create policy "partner_users: read own memberships"
  on public.partner_users
  for select
  to authenticated
  using (user_id = (select auth.uid()));

-- A partner can read its own partner record. No write policies: name and
-- country are managed by us.
create policy "partners: read own partner"
  on public.partners
  for select
  to authenticated
  using (
    id in (
      select pu.partner_id
      from public.partner_users pu
      where pu.user_id = (select auth.uid())
    )
  );

-- A partner can read, insert, update and delete only its own products.
-- "with check" also stops a partner from moving a row to another partner.
create policy "products: partner manages own products"
  on public.products
  for all
  to authenticated
  using (
    partner_id in (
      select pu.partner_id
      from public.partner_users pu
      where pu.user_id = (select auth.uid())
    )
  )
  with check (
    partner_id in (
      select pu.partner_id
      from public.partner_users pu
      where pu.user_id = (select auth.uid())
    )
  );
