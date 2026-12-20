// Runs the same tests on each unedited draft and prints which ones fail.
// A failure counts as a finding only when the control test passed on that draft
// (so the draft really ran) and the failure is a value check (ERR_ASSERTION),
// not a crash of the harness.
import { spawnSync } from 'node:child_process';

const RUNS = ['run-1', 'run-2', 'run-3'];
const results = {};

for (const run of RUNS) {
  const r = spawnSync(process.execPath, ['--test', '--test-concurrency=1', '--test-reporter=tap', 'test/import.test.mjs', 'test/rls.test.mjs'], {
    encoding: 'utf8', env: { ...process.env, TARGET: run }, maxBuffer: 64 * 1024 * 1024,
  });
  const lines = r.stdout.split('\n');
  const tests = {};
  for (let i = 0; i < lines.length; i++) {
    const m = /^(not ok|ok) \d+ - (.*)$/.exec(lines[i]);
    if (!m) continue;
    const name = m[2].replace(/ # .*$/, '');
    let assertion = false;
    for (let j = i + 1; j < lines.length && !/^(not )?ok \d+ - /.test(lines[j]); j++) {
      if (/code: 'ERR_ASSERTION'/.test(lines[j])) assertion = true;
    }
    tests[name] = m[1] === 'ok' ? 'pass' : assertion ? 'FAIL' : 'ERROR';
  }
  results[run] = tests;
}

const names = [...new Set(RUNS.flatMap((run) => Object.keys(results[run])))];
const width = Math.max(...names.map((n) => n.length));
console.log(`${'test'.padEnd(width)}  ${RUNS.join('  ')}`);
for (const name of names) {
  console.log(`${name.padEnd(width)}  ${RUNS.map((run) => (results[run][name] ?? '-').padEnd(run.length)).join('  ')}`);
}
console.log('');
for (const run of RUNS) {
  const control = Object.entries(results[run]).find(([n]) => n.startsWith('control'))?.[1];
  const fails = Object.entries(results[run]).filter(([, s]) => s === 'FAIL').map(([n]) => n);
  const errors = Object.entries(results[run]).filter(([, s]) => s === 'ERROR').map(([n]) => n);
  if (control !== 'pass') console.log(`${run}: control did not pass, so its other results are not findings.`);
  else console.log(`${run}: ${fails.length} failing value check(s)${errors.length ? `, ${errors.length} harness error(s)` : ''}.`);
}
