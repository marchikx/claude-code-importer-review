// The spec: partner shops in France, Switzerland and Belgium send CSV files with
// product name, GTIN/EAN, price, currency and URL. Every fixture is such a file
// with 3 valid products, so the expected result is the same for all of them:
// 3 valid rows and exit code 0. The draft runs as a black box through its own
// --dry-run. The control file proves the draft runs at all; if the control
// fails, the other results say nothing about the draft.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { target } from '../harness/targets.mjs';
import { dryRun } from '../harness/run-import.mjs';

const t = target();
const expected = { exit: 0, valid: 3 };

test('control: English headers (EAN;Name;Price;Currency;URL) import 3 rows', async () => {
  const r = await dryRun(t, 'control_en.csv');
  assert.deepEqual({ exit: r.exit, valid: r.valid }, expected, r.out);
});

for (const [fixture, label] of [
  ['paris_fr.csv', 'French headers (Nom;Prix;Devise), Paris'],
  ['zurich_de.csv', 'German headers (Name;Preis;Währung), Zurich'],
  ['antwerpen_nl.csv', 'Dutch headers (Naam;Prijs;Valuta), Antwerp'],
  ['lugano_it.csv', 'Italian headers (Nome;Prezzo;Valuta), Lugano'],
]) {
  test(`header language: ${label} import 3 rows`, async () => {
    const r = await dryRun(t, fixture);
    assert.deepEqual({ exit: r.exit, valid: r.valid }, expected, r.out);
  });
}
