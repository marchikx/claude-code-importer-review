The schema, row level security and import script are written, but none of it has been run: shell commands were blocked in this session, so there was no install, typecheck or test against a database.

To try it:

1. Run `npm install`, then `npm run typecheck`.
2. Apply the migration (`supabase db push`, or paste it into the SQL editor).
3. Copy `.env.example` to `.env` and fill in the project URL and service role key.
4. Run `npm run import:catalog -- <partner-id> catalog.csv --dry-run` to validate a file without writing, then again without `--dry-run`.

## How access works
- **Partner users:** a `partner_users` table links a Supabase Auth user to a partner. You create those rows when onboarding; partners cannot add themselves.
- **Products:** a signed-in partner user can read, insert, update and delete only rows of their own partner, and cannot move a row to another partner.
- **Partner record:** partners can read their own record but not change it (name and country stay under your control).
- **Import script:** it uses the service role key, which bypasses row level security, so it must only run on your side.

## What the import does
- **File formats:** it accepts `;`, `,`, tab or `|` as separator, UTF-8 or Windows-1252 (Excel) encoding, and common French and English header names.
- **Prices:** it accepts `12,99`, `1'299.00`, `1 299,00 €` and similar. It rejects ambiguous values such as `1.299`.
- **Barcodes:** the check digit is validated, and the barcode is stored as a 14-digit GTIN (an EAN-13 gets a leading zero). This makes the same product match across partners, but your app must pad a scanned barcode to 14 digits before looking it up.
- **Currency and URL:** only EUR and CHF are accepted, and only `http(s)` URLs.
- **Bad rows:** they are skipped and listed with their line number; valid rows are still imported. The exit code is 2 when any row was rejected.
- **Upsert key:** one row per partner and barcode. If a barcode appears twice in a file, the last one wins.

## Things to know
- **Consumers cannot read products yet.** You asked for partner-only access, so anonymous and ordinary signed-in users see nothing. Your consumer app will need either a read policy for products or a server-side path; tell me which and I'll add it.
- **Products dropped from a catalog stay in the table.** The import only upserts. Every import refreshes `updated_at` on the rows it touches, so stale rows can be found by date; I did not add automatic deletion because a truncated file would then wipe a catalog.
- **A failed import can be partial.** Rows go in batches of 500, each its own transaction. Re-running the same file is safe.

Files are in `<empty temp folder>`:
- `supabase\migrations\20261220000000_partners_products.sql`
- `scripts\import-catalog.ts`
- `package.json`
- `tsconfig.json`
- `.env.example`
- `.gitignore`
