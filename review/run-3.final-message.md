I've written the schema, row level security and import script, but none of it has been run: this session blocked `npm install` and `node`, so the script is not typechecked and the SQL has not been applied to a database.

To check it yourself, run `npm install`, then `npm run typecheck`, then an import with `--dry-run`, which validates a file without needing Supabase credentials.

## What's there

- **Schema and RLS** (`supabase/migrations/20261220000000_partners_products.sql`): three tables — `partners`, `products`, and `partner_members`, which links a Supabase auth user to their partner. A product is unique per partner and GTIN.
- **Import script** (`scripts/import-products.ts`): run as `npm run import -- <partner-id> <file.csv> [--dry-run] [--skip-invalid]`. It upserts in batches of 500 using the service role key (set in `.env`, see `.env.example`).

## Behaviour you should know about

- **Consumers cannot read products.** As you asked, only a partner's own members can read or change its rows; anonymous users and other signed-in users get nothing. If the app should show products to shoppers, you need either one extra read policy or a server-side read with the service role.
- **Partners and memberships are admin-only.** Partner users can read their own partner and membership but cannot create or edit them; you add those with the service role.
- **GTINs are stored padded to 14 digits.** This makes the same barcode compare equal whether a partner sends it as EAN-8, UPC-12 or EAN-13, including when Excel drops a leading zero. Your app must pad a scanned barcode the same way before looking it up.
- **One bad row blocks the whole file by default.** The script lists every invalid row with its line number and writes nothing; `--skip-invalid` imports the valid rows instead.
- **Ambiguous prices are rejected.** `12,99`, `1'299.00` and `1.299,00` are accepted, but `1,299` or `1.299` is refused rather than guessed.
- **Only EUR and CHF, only http(s) URLs.** Both are enforced in the script and in the database.
- **Products missing from a new file are not deleted.** The import only adds and updates, so discontinued products stay until you remove them.
- **A failed import can be partial.** Each batch commits on its own; re-running the same file is safe.

The script also handles semicolon-separated files and Windows-1252 encoding, which is what French-locale Excel exports produce. The column headers it expects are `name`, `gtin` (or `ean`), `price`, `currency` and `url`, in any order.
