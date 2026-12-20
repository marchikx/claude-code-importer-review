// Runs a draft's own import script with --dry-run on one CSV file and returns
// its exit code and the number of valid rows it printed. Nothing is written.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { ROOT } from './targets.mjs';

const TSX = join(ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs');
export const PARTNER_ID = '11111111-1111-4111-8111-111111111111';

// Answers the one request a dry run may make: GET /rest/v1/partners?id=eq.<id>.
function partnerLookupStub() {
  const server = createServer((req, res) => {
    const row = { id: PARTNER_ID, name: 'Test partner' };
    const one = (req.headers.accept ?? '').includes('vnd.pgrst.object');
    res.setHeader('content-type', 'application/json');
    if (!req.url.startsWith('/rest/v1/partners')) { res.statusCode = 404; return res.end('{}'); }
    res.end(JSON.stringify(one ? row : [row]));
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

export async function dryRun(t, fixture) {
  const stub = t.needsPartnerLookup ? await partnerLookupStub() : null;
  const env = { ...process.env, SUPABASE_URL: '', SUPABASE_SERVICE_ROLE_KEY: '' };
  if (stub) {
    env.SUPABASE_URL = `http://127.0.0.1:${stub.address().port}`;
    env.SUPABASE_SERVICE_ROLE_KEY = 'stub-key-for-a-local-test-server';
  }
  try {
    const child = spawn(process.execPath, [TSX, t.script, PARTNER_ID, join(ROOT, 'fixtures', fixture), '--dry-run'], { cwd: t.abs, env });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    const exit = await new Promise((resolve) => child.on('close', resolve));
    return { exit, valid: t.validRows(out), out: out.trim() };
  } finally {
    stub?.close();
  }
}
