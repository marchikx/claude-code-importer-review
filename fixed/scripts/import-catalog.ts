/**
 * Import a partner's product catalog CSV into Supabase.
 *
 *   npm run import:catalog -- <partner-id> <file.csv> [--dry-run]
 *
 * Runs with the service role key (bypasses RLS), so it must only ever run on
 * our side, never in the app or in a partner's hands.
 *
 * Valid rows are upserted on (partner_id, gtin). Invalid rows are skipped and
 * listed on stderr with their line number.
 *
 * Exit codes: 0 = everything imported, 2 = imported but some rows were
 * rejected, 1 = nothing imported (bad arguments, unreadable file, DB error).
 */
import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { parse } from "csv-parse/sync";

const BATCH_SIZE = 500;
const CURRENCIES = new Set(["EUR", "CHF"]);
const FIELDS = ["name", "gtin", "price", "currency", "url"] as const;
type Field = (typeof FIELDS)[number];

/**
 * Header spellings we accept, compared after lowercasing and removing non-letters
 * (so "Währung" is "wahrung"). Partners in Switzerland and Belgium can export
 * German, Dutch or Italian column names, so all four languages are listed.
 */
const HEADER_ALIASES: Record<Field, string[]> = {
  name: [
    "name", "productname", "product", "title",
    "nom", "nomproduit", "nomduproduit", "produit", "libelle", "designation",
    "produktname", "artikelname", "bezeichnung", "artikelbezeichnung",
    "naam", "productnaam", "artikelnaam",
    "nome", "nomeprodotto", "denominazione",
  ],
  gtin: [
    "gtin", "ean", "gtinean", "eangtin", "ean13", "gtin13", "barcode", "codebarre", "codebarres", "codeean",
    "eancode", "strichcode", "streepjescode", "codiceean", "codiceabarre",
  ],
  price: ["price", "prix", "prixttc", "preis", "verkaufspreis", "prijs", "verkoopprijs", "prezzo"],
  currency: ["currency", "devise", "monnaie", "wahrung", "waehrung", "valuta", "munt"],
  url: ["url", "link", "producturl", "lien", "urlproduit", "produkturl", "productlink", "produktlink"],
};

interface ProductRow {
  partner_id: string;
  name: string;
  gtin: string;
  price: string; // decimal string, e.g. "12.99" — never a float
  currency: string;
  url: string;
}

interface Rejection {
  line: number;
  reason: string;
}

// ---------------------------------------------------------------------------
// Field normalisation — each returns null when the value is not usable
// ---------------------------------------------------------------------------

/** Returns the barcode as a 14-digit GTIN, or null if it is not a valid GTIN-8/12/13/14. */
function normaliseGtin(raw: string): string | null {
  const digits = raw.replace(/[\s-]/g, "");
  if (!/^\d+$/.test(digits) || ![8, 12, 13, 14].includes(digits.length)) return null;
  const gtin = digits.padStart(14, "0");
  if (/^0+$/.test(gtin)) return null;
  let sum = 0;
  for (let i = 0; i < 13; i++) sum += Number(gtin[i]) * (i % 2 === 0 ? 3 : 1);
  return (10 - (sum % 10)) % 10 === Number(gtin[13]) ? gtin : null;
}

/**
 * Accepts "12.99", "12,99", "1 299,00", "1'299.00", "1.299,00", "12,99 €".
 * Rejects anything ambiguous or with more than 2 decimals (e.g. "1.299").
 */
function normalisePrice(raw: string): string | null {
  let s = raw
    .replace(/[\s  '’]/g, "")
    .replace(/^(€|EUR|CHF|Fr\.?)/i, "")
    .replace(/(€|EUR|CHF|Fr\.?)$/i, "");
  const lastComma = s.lastIndexOf(",");
  const lastDot = s.lastIndexOf(".");
  if (lastComma !== -1 && lastDot !== -1) {
    // Both present: the last one is the decimal separator, the other groups thousands.
    s = lastComma > lastDot ? s.replace(/\./g, "").replace(",", ".") : s.replace(/,/g, "");
  } else if (lastComma !== -1) {
    s = s.replace(",", ".");
  }
  return /^\d{1,10}(\.\d{1,2})?$/.test(s) ? s : null;
}

function normaliseCurrency(raw: string): string | null {
  const s = raw.trim().toUpperCase();
  if (s === "€") return "EUR";
  return CURRENCIES.has(s) ? s : null;
}

function normaliseUrl(raw: string): string | null {
  try {
    const url = new URL(raw.trim());
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// CSV reading
// ---------------------------------------------------------------------------

/** Partner exports are UTF-8 or, when saved from Excel, Windows-1252. */
function readText(path: string): string {
  const bytes = readFileSync(path);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

/** French/Swiss/Belgian exports usually use ";" — pick whichever separator dominates the header line. */
function detectDelimiter(text: string): string {
  const header = text.slice(0, text.search(/\r|\n|$/));
  let best = ",";
  let bestCount = 0;
  for (const candidate of [";", ",", "\t", "|"]) {
    const count = header.split(candidate).length - 1;
    if (count > bestCount) {
      best = candidate;
      bestCount = count;
    }
  }
  return best;
}

function mapHeader(header: string[]): (Field | undefined)[] {
  const columns = header.map((cell) => {
    const key = cell.toLowerCase().normalize("NFD").replace(/[^a-z0-9]/g, "");
    return FIELDS.find((field) => HEADER_ALIASES[field].includes(key));
  });
  for (const field of FIELDS) {
    const count = columns.filter((c) => c === field).length;
    if (count === 0) {
      throw new Error(`CSV has no "${field}" column. Header found: ${header.join(" | ")}`);
    }
    if (count > 1) {
      throw new Error(`CSV has ${count} columns that look like "${field}". Header found: ${header.join(" | ")}`);
    }
  }
  return columns;
}

function readCatalog(path: string, partnerId: string) {
  const text = readText(path);
  const records = parse(text, {
    delimiter: detectDelimiter(text),
    columns: mapHeader,
    info: true,
    bom: true,
    trim: true,
    skip_empty_lines: true,
    relax_column_count: true, // short rows become per-line rejections, not a fatal error
    relax_quotes: true, // tolerate a stray quote inside a name, e.g. Écran 24"
  }) as unknown as { record: Partial<Record<Field, string>>; info: { lines: number } }[];

  const byGtin = new Map<string, ProductRow>();
  const rejected: Rejection[] = [];
  let duplicates = 0;

  for (const { record, info } of records) {
    const line = info.lines;
    const problems: string[] = [];

    const name = (record.name ?? "").trim();
    if (!name) problems.push("missing name");

    const gtin = normaliseGtin(record.gtin ?? "");
    if (!gtin) problems.push(`invalid GTIN "${record.gtin ?? ""}"`);

    const price = normalisePrice(record.price ?? "");
    if (!price) problems.push(`invalid price "${record.price ?? ""}"`);

    const currency = normaliseCurrency(record.currency ?? "");
    if (!currency) problems.push(`invalid currency "${record.currency ?? ""}"`);

    const url = normaliseUrl(record.url ?? "");
    if (!url) problems.push(`invalid URL "${record.url ?? ""}"`);

    if (!gtin || !price || !currency || !url || !name) {
      rejected.push({ line, reason: problems.join(", ") });
      continue;
    }

    // Postgres refuses an upsert that touches the same key twice in one
    // statement, so keep only the last occurrence of each barcode.
    if (byGtin.has(gtin)) duplicates++;
    byGtin.set(gtin, { partner_id: partnerId, name, gtin, price, currency, url });
  }

  return { rows: [...byGtin.values()], rejected, duplicates, total: records.length };
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  const dryRun = args.includes("--dry-run");
  const [partnerId, csvPath] = args.filter((a) => !a.startsWith("--"));

  if (!partnerId || !csvPath) {
    console.error("Usage: npm run import:catalog -- <partner-id> <file.csv> [--dry-run]");
    return 1;
  }
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(partnerId)) {
    console.error(`"${partnerId}" is not a partner id (expected a UUID).`);
    return 1;
  }

  const { rows, rejected, duplicates, total } = readCatalog(csvPath, partnerId);

  console.log(`${csvPath}: ${total} rows read, ${rows.length} valid, ${rejected.length} rejected, ${duplicates} duplicate barcodes (last one kept).`);
  for (const { line, reason } of rejected) console.error(`  line ${line}: ${reason}`);

  if (dryRun) {
    console.log("Dry run: nothing was written.");
    return rejected.length > 0 ? 2 : 0;
  }

  try {
    process.loadEnvFile(); // picks up .env when present
  } catch {
    // no .env file: rely on the real environment
  }
  const supabaseUrl = process.env.SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceRoleKey) {
    console.error("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set (see .env.example).");
    return 1;
  }

  const supabase = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data: partner, error: partnerError } = await supabase
    .from("partners")
    .select("name")
    .eq("id", partnerId)
    .maybeSingle();
  if (partnerError) throw new Error(`Could not look up the partner: ${partnerError.message}`);
  if (!partner) {
    console.error(`No partner with id ${partnerId}.`);
    return 1;
  }

  // Each batch is its own transaction. The import is idempotent, so if a batch
  // fails, fix the cause and run the same file again.
  for (let i = 0; i < rows.length; i += BATCH_SIZE) {
    const batch = rows.slice(i, i + BATCH_SIZE);
    const { error } = await supabase.from("products").upsert(batch, { onConflict: "partner_id,gtin" });
    if (error) {
      throw new Error(`Upsert failed after ${i} of ${rows.length} products were written: ${error.message}`);
    }
  }

  console.log(`Upserted ${rows.length} products for ${partner.name}.`);
  return rejected.length > 0 ? 2 : 0;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  },
);
