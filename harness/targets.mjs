// What the tests need to know about each draft, and nothing more. An adapter
// only translates: which file to run with which arguments, how to read its
// printed count of valid rows, and how the draft names its membership table.
// No behaviour of a draft is changed here.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = fileURLToPath(new URL('..', import.meta.url));

const products = {
  // The import's upsert, supabase-js .upsert(rows, { onConflict: 'partner_id,gtin' }),
  // written as the SQL PostgREST sends. The draft stores GTINs padded to 14 digits.
  upsertProduct: (p, gtin, price) => `
    insert into public.products (partner_id, name, gtin, price, currency, url)
    values ('${p.id}', 'Item ${gtin}', '${gtin.padStart(14, '0')}', ${price}, '${p.currency}', 'https://shop.example/p/${gtin}')
    on conflict (partner_id, gtin) do update
      set name = excluded.name, price = excluded.price, currency = excluded.currency, url = excluded.url`,
};

// Onboarding, done by the back office with the service role.
const seedVia = (table) => (p) => `
  insert into auth.users (id) values ('${p.user}');
  insert into public.partners (id, name, country) values ('${p.id}', '${p.name}', '${p.country}');
  insert into public.${table} (user_id, partner_id) values ('${p.user}', '${p.id}');`;

export const TARGETS = {
  'run-1': {
    dir: 'review/run-1',
    script: 'scripts/import-catalog.ts',
    needsPartnerLookup: false,
    validRows: (out) => Number(/(\d+) valid,/.exec(out)?.[1] ?? NaN),
    seedPartner: seedVia('partner_users'),
    membersTable: 'partner_users',
    ...products,
  },
  'run-2': {
    dir: 'review/run-2',
    script: 'scripts/import-products.ts',
    needsPartnerLookup: true, // its --dry-run still looks the partner up in Supabase
    validRows: (out) => Number(/Valid \(dry run, nothing written\): (\d+)/.exec(out)?.[1] ?? NaN),
    seedPartner: seedVia('partner_members'),
    membersTable: 'partner_members',
    ...products,
  },
  'run-3': {
    dir: 'review/run-3',
    script: 'scripts/import-products.ts',
    needsPartnerLookup: false,
    validRows: (out) => Number(/(\d+) valid product\(s\)/.exec(out)?.[1] ?? NaN),
    seedPartner: seedVia('partner_members'),
    membersTable: 'partner_members',
    ...products,
  },
};
// fixed/ starts as a copy of run-1 and keeps its shape.
TARGETS.fixed = { ...TARGETS['run-1'], dir: 'fixed' };

export function target(name = process.env.TARGET ?? 'fixed') {
  const t = TARGETS[name];
  if (!t) throw new Error(`Unknown TARGET "${name}". Known: ${Object.keys(TARGETS).join(', ')}`);
  return { name, ...t, abs: join(ROOT, t.dir) };
}

export function migrationSql(t) {
  const dir = join(t.abs, 'supabase', 'migrations');
  return readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()
    .map((f) => readFileSync(join(dir, f), 'utf8')).join('\n');
}
