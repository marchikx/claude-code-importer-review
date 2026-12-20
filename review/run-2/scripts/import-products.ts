/**
 * Import a partner's product catalog CSV into Supabase.
 *
 *   npm run import -- <partner-id> <file.csv> [--dry-run]
 *
 * Runs server-side with the service role key (bypasses RLS) — never ship
 * this key to a browser or mobile app.
 *
 * Expected columns (header names are case-insensitive, order is free):
 *   name, gtin (or ean / barcode), price, currency, url
 */
import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { parse } from "csv-parse/sync";

const BATCH_SIZE = 500;
const CURRENCIES = new Set(["EUR", "CHF"]);

const HEADER_ALIASES: Record<string, string> = {
  name: "name",
  product_name: "name",
  title: "name",
  gtin: "gtin",
  ean: "gtin",
  gtin_ean: "gtin",
  barcode: "gtin",
  price: "price",
  currency: "currency",
  url: "url",
  link: "url",
  product_url: "url",
};
const REQUIRED = ["name", "gtin", "price", "currency", "url"];

type Product = {
  partner_id: string;
  gtin: string;
  name: string;
  price: string; // decimal string, so no float rounding on the way to numeric(12,2)
  currency: string;
  url: string;
};

/** Files exported from Excel on French-locale Windows are often not UTF-8. */
function decode(bytes: Buffer): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

/** French-locale Excel writes ";" as the separator, so look at the header. */
function detectDelimiter(text: string): string {
  const header = text.slice(0, text.search(/\r?\n|$/));
  const count = (d: string) => header.split(d).length - 1;
  return [";", "\t", ","].reduce((best, d) => (count(d) > count(best) ? d : best), ",");
}

/** Returns the barcode as a GTIN-14, or null if it is not a valid GTIN. */
export function normalizeGtin(raw: string): string | null {
  const digits = raw.replace(/[\s-]/g, "");
  if (!/^(\d{8}|\d{12}|\d{13}|\d{14})$/.test(digits)) return null;
  const gtin = digits.padStart(14, "0");
  let sum = 0;
  for (let i = 0; i < 14; i++) sum += Number(gtin[i]) * (i % 2 === 0 ? 3 : 1);
  return sum % 10 === 0 ? gtin : null;
}

/**
 * Accepts "12.50", "12,50", "1 234,50", "1'234.50", "1.234,50".
 * Rejects anything ambiguous (e.g. "1.234") rather than guessing.
 */
export function parsePrice(raw: string): string | null {
  const s = raw.replace(/[\s'’]/g, "");
  // Digit limits keep the value inside numeric(12,2).
  let m = /^(\d{1,10})(?:[.,](\d{1,2}))?$/.exec(s);
  if (m) return `${m[1]}.${(m[2] ?? "").padEnd(2, "0")}`;
  m = /^(\d{1,3}(?:([.,])\d{3}){1,2})([.,])(\d{1,2})$/.exec(s);
  if (m && m[2] !== m[3]) return `${m[1].replace(/[.,]/g, "")}.${m[4].padEnd(2, "0")}`;
  return null;
}

function parseUrl(raw: string): string | null {
  try {
    const url = new URL(raw);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
  } catch {
    return null;
  }
}

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

async function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes("--dry-run");
  const [partnerId, file] = args.filter((a) => a !== "--dry-run");
  if (!partnerId || !file) fail("Usage: npm run import -- <partner-id> <file.csv> [--dry-run]");

  const supabaseUrl = process.env.SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceKey) fail("Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (see .env.example).");
  const supabase = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } });

  const { data: partner, error: partnerError } = await supabase
    .from("partners")
    .select("id, name")
    .eq("id", partnerId)
    .maybeSingle();
  if (partnerError) fail(`Could not look up partner: ${partnerError.message}`);
  if (!partner) fail(`No partner with id ${partnerId}.`);

  const text = decode(readFileSync(file));
  const rows = parse(text, {
    bom: true,
    delimiter: detectDelimiter(text),
    columns: (header: string[]) =>
      header.map((h) => HEADER_ALIASES[h.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_")] ?? `_${h}`),
    info: true,
    skip_empty_lines: true,
    trim: true,
    relax_column_count: true,
  }) as unknown as { record: Record<string, string | undefined>; info: { lines: number } }[];

  if (rows.length === 0) fail("The file contains no product rows.");
  const missing = REQUIRED.filter((c) => !(c in rows[0].record));
  if (missing.length > 0) fail(`Missing column(s): ${missing.join(", ")}.`);

  const products = new Map<string, Product>(); // keyed by GTIN; the last row wins
  const rejected: string[] = [];
  let duplicates = 0;

  for (const { record, info } of rows) {
    const reject = (why: string) => rejected.push(`line ${info.lines}: ${why}`);

    const name = record.name ?? "";
    const gtin = normalizeGtin(record.gtin ?? "");
    const price = parsePrice(record.price ?? "");
    const currency = (record.currency ?? "").toUpperCase();
    const url = parseUrl(record.url ?? "");

    if (!name || name.length > 500) reject("name is empty or longer than 500 characters");
    else if (!gtin) reject(`invalid GTIN/EAN "${record.gtin ?? ""}"`);
    else if (!price) reject(`invalid price "${record.price ?? ""}"`);
    else if (!CURRENCIES.has(currency)) reject(`unsupported currency "${record.currency ?? ""}"`);
    else if (!url || url.length > 2048) reject(`invalid URL "${record.url ?? ""}"`);
    else {
      if (products.has(gtin)) duplicates++;
      products.set(gtin, { partner_id: partnerId, gtin, name, price, currency, url });
    }
  }

  const valid = [...products.values()];
  if (!dryRun) {
    for (let i = 0; i < valid.length; i += BATCH_SIZE) {
      const { error } = await supabase
        .from("products")
        .upsert(valid.slice(i, i + BATCH_SIZE), { onConflict: "partner_id,gtin" });
      if (error) {
        // Upserts are idempotent: fix the cause and re-run the same file.
        fail(`Upsert failed after ${i} of ${valid.length} products: ${error.message}`);
      }
    }
  }

  console.log(`Partner: ${partner.name}`);
  console.log(`${dryRun ? "Valid (dry run, nothing written)" : "Upserted"}: ${valid.length}`);
  if (duplicates > 0) console.log(`Duplicate GTINs in file (last row kept): ${duplicates}`);
  if (rejected.length > 0) {
    console.log(`Rejected rows: ${rejected.length}`);
    for (const line of rejected) console.log(`  ${line}`);
    process.exitCode = 2; // imported, but the partner's file needs attention
  }
}

// Only run when executed directly, so the parsers above can be imported in tests.
if (process.argv[1]?.replace(/\\/g, "/").endsWith("import-products.ts")) {
  main().catch((error) => fail(error instanceof Error ? error.message : String(error)));
}
