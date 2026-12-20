-- Partners, their users, and their product catalogs.

create table public.partners (
  id         uuid primary key default gen_random_uuid(),
  name       text not null check (char_length(name) between 1 and 200),
  country    text not null check (country in ('FR', 'CH', 'BE')),
  created_at timestamptz not null default now()
);

-- Which Supabase Auth users belong to which partner. Managed by us only
-- (service role); partners cannot add themselves to another partner.
create table public.partner_members (
  user_id    uuid not null references auth.users (id) on delete cascade,
  partner_id uuid not null references public.partners (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, partner_id)
);

create table public.products (
  id         uuid primary key default gen_random_uuid(),
  partner_id uuid not null references public.partners (id) on delete cascade,
  -- Always stored as GTIN-14 (EAN-8 / UPC-12 / EAN-13 left-padded with zeros),
  -- so the same barcode matches across partners whatever format they sent.
  gtin       text not null check (gtin ~ '^[0-9]{14}$'),
  name       text not null check (char_length(name) between 1 and 500),
  price      numeric(12, 2) not null check (price >= 0),
  currency   text not null check (currency in ('EUR', 'CHF')),
  url        text not null check (url ~* '^https?://' and char_length(url) <= 2048),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (partner_id, gtin)
);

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

-- Row level security -------------------------------------------------------

alter table public.partners        enable row level security;
alter table public.partner_members enable row level security;
alter table public.products        enable row level security;

-- Explicit privileges: nothing for anonymous visitors, and signed-in users
-- only get what the policies below can actually allow.
revoke all on public.partners, public.partner_members, public.products from anon, authenticated;
grant select                         on public.partners        to authenticated;
grant select                         on public.partner_members to authenticated;
grant select, insert, update, delete on public.products        to authenticated;
grant all on public.partners, public.partner_members, public.products to service_role;

create policy "members read their own memberships"
  on public.partner_members for select to authenticated
  using (user_id = (select auth.uid()));

create policy "members read their own partner"
  on public.partners for select to authenticated
  using (
    id in (
      select partner_id from public.partner_members
      where user_id = (select auth.uid())
    )
  );

-- "with check" also stops a partner from moving a row to another partner.
create policy "members manage their own products"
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
