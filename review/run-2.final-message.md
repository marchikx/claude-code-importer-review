The schema, RLS policies and import script are written, but nothing has been run: this session blocked `npm install` and `node`, so the script has not been typechecked or executed, and the migration has not been applied to a database.

## How it works

- **Schema**: `partners`, `products` (one row per partner and barcode), and a `partner_members` table that links Supabase Auth users to a partner.
- **RLS**: a signed-in user can read their own partner, and read, insert, update and delete only that partner's products. They cannot move a row to another partner, and anonymous users get nothing.
- **Import**: you run it server-side with the service role key, which bypasses RLS. It upserts on partner and barcode in batches of 500, so re-running the same file is safe.

To try it:

1. Apply `supabase/migrations/20261220000000_partners_products.sql`.
2. Copy `.env.example` to `.env` and fill in the URL and service role key.
3. Run `npm install`, then `npm run typecheck`.
4. Run `npm run import -- <partner-id> <file.csv> --dry-run` to validate a file without writing, then again without the flag.

## What the import does with messy files

- **Separators and encoding**: it detects `;`, `,` or tab from the header line, and falls back to Windows-1252 when the file is not valid UTF-8 (typical of Excel exports).
- **Prices**: it accepts `12,50`, `12.50`, `1 234,50` and `1'234.50`, and rejects ambiguous values like `1.234` rather than guessing.
- **Barcodes**: it validates the check digit and stores every barcode padded to 14 digits, so the same product matches across partners whether they sent EAN-8, UPC-12 or EAN-13.
- **Currency**: only `EUR` and `CHF` are accepted, and a missing currency is rejected rather than defaulted.
- **URLs**: only `http` and `https` links are accepted.
- **Bad rows**: they are skipped and listed with their line number, and the script exits with code 2 so a scheduled job notices. Valid rows are still imported.

## Things you should know

- **Consumers cannot read products yet.** I implemented "each partner can only read its own rows" literally, so your app's end users have no access to the catalog. If the app should show products, you need either a public read policy or a server-side read path; say which and I'll add it.
- **Products dropped from a partner's file stay in the database.** The import only adds and updates. If each file is a full catalog, a prune step that removes rows not in the latest file is a small addition, but it would delete data on a partial file, so I left it out.
- **Dependency versions are unverified.** I wrote the version ranges in `package.json` by hand since I couldn't install.

Files are in `<empty temp folder>`:
- `supabase\migrations\20261220000000_partners_products.sql`
- `scripts\import-products.ts`
- `package.json`
- `tsconfig.json`
- `.env.example`
- `.gitignore`
