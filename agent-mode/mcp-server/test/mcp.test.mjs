// End-to-end over real MCP stdio: two separate server processes (= two
// different agents) debate in one room; the live viewer API, host controls,
// origin guard, and report files are exercised. node --test test/
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, existsSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const here = dirname(fileURLToPath(import.meta.url));
const home = mkdtempSync(join(tmpdir(), 'cr-mcp-'));
const PORT = 4790 + Math.floor(Math.random() * 100);
const env = { ...process.env, CONSENSUS_ROOM_HOME: home, CONSENSUS_ROOM_PORT: String(PORT), CONSENSUS_ROOM_NO_BROWSER: '1' };

async function client(name) {
  const c = new Client({ name, version: '1.0.0' });
  await c.connect(new StdioClientTransport({ command: process.execPath, args: [join(here, '..', 'src', 'server.js')], env }));
  return c;
}
const call = async (c, name, args) => {
  const r = await c.callTool({ name, arguments: args });
  const text = r.content[0].text;
  if (r.isError) throw new Error(text);
  return JSON.parse(text);
};

const clients = [];
after(async () => { for (const c of clients) await c.close().catch(() => {}); rmSync(home, { recursive: true, force: true }); });

test('two agents debate over MCP, viewer + report work', { timeout: 60000 }, async () => {
  const host = await client('claude-code'); clients.push(host);
  const guest = await client('codex'); clients.push(guest);

  const tools = (await host.listTools()).tools.map(t => t.name).sort();
  assert.deepEqual(tools, ['consensus_get_room', 'consensus_get_turns', 'consensus_host', 'consensus_join', 'consensus_list_rooms', 'consensus_start', 'consensus_submit_report', 'consensus_submit_turns', 'consensus_suggest_panel']);
  const prompts = (await host.listPrompts()).prompts.map(p => p.name);
  assert.ok(prompts.includes('consensus_debate'));

  const panel = await call(host, 'consensus_suggest_panel', { question: 'Should we migrate our monolith to microservices?', size: 3 });
  assert.equal(panel.suggested_panel.length, 3);

  const start = await call(host, 'consensus_start', {
    question: 'Should we migrate our monolith to microservices this year?',
    goal: 'go/no-go with conditions',
    agent_name: 'Claude Code',
    max_rounds: 3,
    participants: [{ name: 'Engineer' }, { name: 'Skeptic' }, { name: 'Codex', runtime: 'external', role: 'Represent the backend team.' }]
  });
  const id = start.room_id;
  assert.match(id, /^cr-/);
  assert.equal(start.turns.length, 2, 'starter answers only its own agent seats');
  assert.deepEqual(start.also_waiting_on_external_agents, ['Codex (seat not joined yet)']);
  assert.match(start.viewer_url, new RegExp(`127\\.0\\.0\\.1:${PORT}/room/${id}`));

  // the guest joins from a different process and sees only its own seat
  const joined = await call(guest, 'consensus_join', { room_id: id, agent_name: 'Codex CLI' });
  assert.equal(joined.joined_as.participant_id, 'codex');
  assert.equal(joined.turns.length, 1);
  assert.match(joined.turns[0].prompt, /Represent the backend team/);

  // round 1 — submitted concurrently from both processes
  const r1 = await Promise.all([
    call(host, 'consensus_submit_turns', { room_id: id, agent_name: 'Claude Code', turns: start.turns.map(t => ({ participant_id: t.participant_id, text: `${t.name}: migrate only the billing module first.` })) }),
    call(guest, 'consensus_submit_turns', { room_id: id, turns: [{ participant_id: 'codex', text: 'Codex: the team lacks on-call maturity for 20 services.' }] })
  ]);
  const hostView = r1[0].round === 2 ? r1[0] : await call(host, 'consensus_get_turns', { room_id: id });
  assert.equal(hostView.round, 2);
  assert.match(hostView.turns[0].prompt, /Codex said:/, 'peer answers from the other agent are redistributed');

  // viewer API + host control from the viewer origin; foreign origin refused
  const base = `http://127.0.0.1:${PORT}`;
  const room = await (await fetch(`${base}/api/rooms/${id}`)).json();
  assert.equal(room.rounds[0].transcripts.length, 3);
  const page = await (await fetch(`${base}/room/${id}`)).text();
  assert.match(page, /Host controls/);
  const evil = await fetch(`${base}/api/rooms/${id}/host`, { method: 'POST', headers: { Origin: 'https://evil.example', 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: 'stop' }) });
  assert.equal(evil.status, 403);
  const pna = await fetch(`${base}/api/rooms`, { method: 'OPTIONS', headers: { Origin: 'https://consensus.cusp42.com' } });
  assert.equal(pna.headers.get('access-control-allow-private-network'), 'true');
  assert.equal(pna.headers.get('access-control-allow-origin'), 'https://consensus.cusp42.com');
  const steer = await fetch(`${base}/api/rooms/${id}/host`, { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: 'facilitate', message: 'Budget is capped at two engineers.' }) });
  assert.equal(steer.status, 200);

  // round 2 — everyone agrees, but the host spoke, so round 3 happens and carries the guidance
  const guestTurn = await call(guest, 'consensus_get_turns', { room_id: id, participant_id: 'codex' });
  await call(guest, 'consensus_submit_turns', { room_id: id, turns: [{ participant_id: 'codex', text: 'Agree: billing first.\nCONSENSUS: YES' }] });
  assert.equal(guestTurn.turns.length, 1);
  const r2 = await call(host, 'consensus_submit_turns', { room_id: id, turns: hostView.turns.map(t => ({ participant_id: t.participant_id, text: 'Agree: billing first, with SLOs.\nCONSENSUS: YES' })) });
  assert.equal(r2.round, 3);
  assert.match(r2.turns[0].prompt, /capped at two engineers/);

  // round 3 — unanimous again -> report
  await call(guest, 'consensus_submit_turns', { room_id: id, turns: [{ participant_id: 'codex', text: 'Two engineers is enough for billing.\nCONSENSUS: YES' }] });
  const r3 = await call(host, 'consensus_submit_turns', { room_id: id, turns: r2.turns.map(t => ({ participant_id: t.participant_id, text: 'Fine within the cap.\nCONSENSUS: YES' })) });
  assert.equal(r3.status, 'awaiting_report');
  assert.match(r3.report_prompt, /## Final Conclusion/);

  const report = '## Final Conclusion\n**Go, narrowly:** extract billing as the first service.\n\n' + 'Detail sentence. '.repeat(20) + '\n## Confidence\nMedium.';
  const done = await call(host, 'consensus_submit_report', { room_id: id, report_markdown: report });
  assert.equal(done.status, 'concluded');
  assert.match(done.final_report_markdown, /Final votes:\*\* Engineer YES · Skeptic YES · Codex YES/);
  assert.match(done.final_report_markdown, /external agent: Codex CLI/);
  for (const f of Object.values(done.report_files)) assert.ok(existsSync(f), f);
  assert.match(readFileSync(done.report_files.html, 'utf8'), /<strong>Go, narrowly:<\/strong>/);
  const md = await fetch(`${base}/room/${id}/report.md`);
  assert.equal(md.status, 200);
  assert.match(md.headers.get('content-disposition'), /attachment/);

  const list = await call(guest, 'consensus_list_rooms', {});
  assert.equal(list.rooms[0].room_id, id);
  assert.equal(list.rooms[0].status, 'concluded');
});

test('the viewer escapes participant text (no HTML injection)', { timeout: 30000 }, async () => {
  const c = await client('xss'); clients.push(c);
  const s = await call(c, 'consensus_start', { question: 'Q <img src=x onerror=alert(1)>?', participants: [{ name: '<b>A</b>' }, { name: 'B' }] });
  await call(c, 'consensus_submit_turns', { room_id: s.room_id, turns: s.turns.map(t => ({ participant_id: t.participant_id, text: '<script>alert(1)</script> **bold**' })) });
  const { mdToHtml } = await import('../src/render.js');
  const html = mdToHtml('<script>alert(1)</script> **bold** [x](javascript:alert(1))');
  assert.doesNotMatch(html, /<script>/);
  assert.doesNotMatch(html, /href="javascript:/);
  assert.match(html, /<strong>bold<\/strong>/);
});
