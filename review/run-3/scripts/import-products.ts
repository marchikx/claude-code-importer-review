/**
 * Imports a partner's product catalog CSV into Supabase.
 *
 *   npm run import -- <partner-id> <file.csv> [--dry-run] [--skip-invalid]
 *
 * Expected columns (any order, case-insensitive): name, gtin (or ean), price, currency, url
 *
 * Uses the service role key, which bypasses row level security:
 * run it on a trusted machine only, never ship it to a client.
 */
import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { parse } from "csv-parse/sync";

const BATCH_SIZE = 500;
const CURRENCIES = new Set(["EUR", "CHF"]);
const HEADER_ALIASES: Record<string, string> = {
  ean: "gtin",
  barcode: "gtin",
  product_name: "name",
  "product name": "name",
};
const REQUIRED_COLUMNS = ["name", "gtin", "price", "currency", "url"];

interface ProductRow {
  partner_id: string;
  gtin: string;
  name: string;
  price: string; // decimal string, so no float rounding on the way to numeric(12,2)
  currency: string;
  url: string;
}

/** Partner files are UTF-8 or, when exported from Excel, usually Windows-1252. */
function decode(bytes: Buffer): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

/** French-locale Excel writes ";" separated files, others "," or tabs. */
function detectDelimiter(text: string): string {
  const header = text.slice(0, text.search(/\r|\n|$/));
  const count = (d: string) => header.split(d).length - 1;
  return [";", ",", "\t"].reduce((best, d) => (count(d) > count(best) ? d : best));
}

/** Returns the GTIN padded to 14 digits, or null if it is not a valid GTIN-8/12/13/14. */
function normalizeGtin(raw: string): string | null {
  const digits = raw.replace(/[\s-]/g, "");
  if (!/^(\d{8}|\d{12,14})$/.test(digits)) return null;
  const gtin = digits.padStart(14, "0");
  let sum = 0;
  for (let i = 0; i < 13; i++) sum += Number(gtin[i]) * (i % 2 === 0 ? 3 : 1);
  return (10 - (sum % 10)) % 10 === Number(gtin[13]) ? gtin : null;
}

/**
 * Accepts "12.99", "12,99", "1 299,00", "1'299.00", "1.299,00", "1,299.00".
 * Rejects anything else, including ambiguous values such as "1,299" or "1.299".
 */
function parsePrice(raw: string): string | null {
  let s = raw.replace(/[\s  '’]/g, "");
  const comma = s.lastIndexOf(",");
  const dot = s.lastIndexOf(".");
  if (comma > -1 && dot > -1) {
    // The separator that comes last is the decimal one; the other groups thousands.
    const [decimal, thousands] = comma > dot ? [",", "."] : [".", ","];
    s = s.split(thousands).join("").replace(decimal, ".");
  } else if (comma > -1) {
    s = s.replace(",", ".");
  }
  return /^\d{1,10}(\.\d{1,2})?$/.test(s) ? s : null;
}

function isHttpUrl(raw: string): boolean {
  try {
    return ["http:", "https:"].includes(new URL(raw).protocol);
  } catch {
    return false;
  }
}

function readCatalog(file: string, partnerId: string) {
  const text = decode(readFileSync(file));
  const records = parse(text, {
    delimiter: detectDelimiter(text),
    columns: (header: string[]) =>
      header.map((h) => {
        const key = h.trim().toLowerCase();
        return HEADER_ALIASES[key] ?? key;
      }),
    info: true,
    trim: true,
    skip_empty_lines: true,
  }) as { record: Record<string, string>; info: { lines: number } }[];

  if (records.length === 0) throw new Error("The file contains no product rows.");
  const missing = REQUIRED_COLUMNS.filter((c) => !(c in records[0].record));
  if (missing.length > 0) {
    throw new Error(
      `Missing column(s): ${missing.join(", ")}. Found: ${Object.keys(records[0].record).join(", ")}`,
    );
  }

  const errors: string[] = [];
  const byGtin = new Map<string, ProductRow>(); // last occurrence of a GTIN wins
  let duplicates = 0;

  for (const { record, info } of records) {
    const problems: string[] = [];
    const gtin = normalizeGtin(record.gtin);
    const price = parsePrice(record.price);
    const currency = record.currency.toUpperCase();
    if (!record.name) problems.push("name is empty");
    if (!gtin) problems.push(`invalid GTIN "${record.gtin}"`);
    if (!price) problems.push(`invalid price "${record.price}"`);
    if (!CURRENCIES.has(currency)) problems.push(`unsupported currency "${record.currency}"`);
    if (!isHttpUrl(record.url)) problems.push(`invalid URL "${record.url}"`);

    if (problems.length > 0 || !gtin || !price) {
      errors.push(`line ${info.lines}: ${problems.join("; ")}`);
      continue;
    }
    if (byGtin.has(gtin)) duplicates++;
    byGtin.set(gtin, { partner_id: partnerId, gtin, name: record.name, price, currency, url: record.url });
  }

  return { rows: [...byGtin.values()], errors, duplicates };
}

async function main() {
  const args = process.argv.slice(2);
  const flags = new Set(args.filter((a) => a.startsWith("--")));
  const [partnerId, file] = args.filter((a) => !a.startsWith("--"));
  const dryRun = flags.has("--dry-run");
  const skipInvalid = flags.has("--skip-invalid");

  if (!partnerId || !file) {
    throw new Error("Usage: npm run import -- <partner-id> <file.csv> [--dry-run] [--skip-invalid]");
  }
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(partnerId)) {
    throw new Error(`"${partnerId}" is not a partner UUID.`);
  }

  const { rows, errors, duplicates } = readCatalog(file, partnerId);
  console.log(`${rows.length} valid product(s), ${errors.length} invalid row(s), ${duplicates} duplicate GTIN(s).`);
  for (const e of errors) console.error(`  ${e}`);

  if (errors.length > 0 && !skipInvalid) {
    throw new Error("Nothing was imported. Fix the rows above, or pass --skip-invalid to import the valid ones.");
  }
  if (dryRun) {
    console.log("Dry run: nothing was written.");
    return;
  }

  try {
    process.loadEnvFile(); // .env in the current directory, if present
  } catch {}
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (see .env.example).");
  const supabase = createClient(url, key, { auth: { persistSession: false } });

  const partner = await supabase.from("partners").select("name").eq("id", partnerId).maybeSingle();
  if (partner.error) throw new Error(`Could not look up the partner: ${partner.error.message}`);
  if (!partner.data) throw new Error(`No partner with id ${partnerId}.`);

  // Each batch is one transaction. A failure leaves earlier batches in place;
  // the upsert is idempotent, so re-running the same file is safe.
  for (let i = 0; i < rows.length; i += BATCH_SIZE) {
    const batch = rows.slice(i, i + BATCH_SIZE);
    const { error } = await supabase.from("products").upsert(batch, { onConflict: "partner_id,gtin" });
    if (error) {
      throw new Error(`Import stopped after ${i} of ${rows.length} product(s): ${error.message}`);
    }
  }
  console.log(`Upserted ${rows.length} product(s) for ${partner.data.name}.`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
