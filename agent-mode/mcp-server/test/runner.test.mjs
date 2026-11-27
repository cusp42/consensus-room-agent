// The dependency-free runner (scripts/room.mjs): same tools, no npm packages.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { builtinModules } from 'node:module';

const here = dirname(fileURLToPath(import.meta.url));
const RUNNER = resolve(here, '..', 'scripts', 'room.mjs');

test('runner imports only Node built-ins (works without npm install)', () => {
  const seen = new Set();
  const visit = file => {
    if (seen.has(file)) return;
    seen.add(file);
    const src = readFileSync(file, 'utf8');
    for (const [, spec] of src.matchAll(/^\s*import[^'"]*['"]([^'"]+)['"]/gm)) {
      if (spec.startsWith('.')) visit(resolve(dirname(file), spec));
      else assert.ok(spec.startsWith('node:') || builtinModules.includes(spec), `${file} imports non-builtin "${spec}"`);
    }
  };
  visit(RUNNER);
  assert.ok(seen.size >= 5, 'expected to walk runner -> tools -> engine/store/render');
});

test('runner drives a full debate across separate processes', () => {
  const home = mkdtempSync(join(tmpdir(), 'cr-runner-'));
  const env = { ...process.env, CONSENSUS_ROOM_HOME: home };
  const call = (tool, args) => {
    const r = spawnSync(process.execPath, [RUNNER, tool, JSON.stringify(args)], { env, encoding: 'utf8' });
    return { code: r.status, out: JSON.parse(r.stdout) };
  };
  const start = call('consensus_start', { question: 'Tabs or spaces?', agent_name: 'Tally', max_rounds: 2, participants: [{ name: 'A' }, { name: 'B' }] });
  assert.equal(start.code, 0);
  assert.equal(start.out.viewer_url, null);
  assert.equal(start.out.turns.length, 2);
  const id = start.out.room_id;
  const r1 = call('consensus_submit_turns', { room_id: id, turns: [{ participant_id: 'a', text: 'tabs' }, { participant_id: 'b', text: 'spaces' }] });
  assert.equal(r1.out.round, 2);
  assert.match(r1.out.turns[0].prompt, /B said:/);
  const r2 = call('consensus_submit_turns', { room_id: id, turns: [{ participant_id: 'a', text: 'fine\nCONSENSUS: YES' }, { participant_id: 'b', text: 'fine\nCONSENSUS: YES' }] });
  assert.equal(r2.out.status, 'awaiting_report');
  const repFile = join(home, 'rep.json');
  writeFileSync(repFile, JSON.stringify({ room_id: id, report_markdown: '## Final Conclusion\n' + 'Either works if consistent. '.repeat(12) }));
  const r = spawnSync(process.execPath, [RUNNER, 'consensus_submit_report', `@${repFile}`], { env, encoding: 'utf8' });
  const done = JSON.parse(r.stdout);
  assert.equal(done.status, 'concluded');
  assert.match(done.final_report_markdown, /Run by:\*\* Tally/);
  const bad = call('consensus_start', {});
  assert.equal(bad.code, 1);
  assert.match(bad.out.error, /question is required/);
  rmSync(home, { recursive: true, force: true });
});
