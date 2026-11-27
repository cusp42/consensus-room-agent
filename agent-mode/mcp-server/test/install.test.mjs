// Installer tests against a throwaway HOME (never touches real agent configs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const here = dirname(fileURLToPath(import.meta.url));
const INSTALLER = resolve(here, '..', '..', 'install.mjs');
const SKILL = resolve(here, '..', '..', 'skill', 'consensus-room', 'SKILL.md');
const run = (home, ...args) => spawnSync(process.execPath, [INSTALLER, ...args], { env: { ...process.env, CONSENSUS_ROOM_INSTALL_HOME: home }, encoding: 'utf8' });

function fakeHome() {
  const home = mkdtempSync(join(tmpdir(), 'cr-install-'));
  // existing user configs that must survive
  mkdirSync(join(home, '.codex'), { recursive: true });
  writeFileSync(join(home, '.codex', 'config.toml'), 'model = "some-model"\n\n[mcp_servers.other]\ncommand = "npx"\nargs = ["other"]\n');
  mkdirSync(join(home, '.cursor'), { recursive: true });
  writeFileSync(join(home, '.cursor', 'mcp.json'), JSON.stringify({ mcpServers: { other: { command: 'x' } } }));
  mkdirSync(join(home, '.gemini'), { recursive: true });
  writeFileSync(join(home, '.gemini', 'settings.json'), JSON.stringify({ theme: 'dark' }));
  writeFileSync(join(home, '.gemini', 'GEMINI.md'), '# My own notes\nKeep answers short.\n');
  mkdirSync(join(home, '.copilot'), { recursive: true });
  mkdirSync(join(home, 'vscode-user'), { recursive: true });
  writeFileSync(join(home, 'vscode-user', 'mcp.json'), '// user comment\n{\n  "servers": { "other": { "type": "stdio", "command": "y" } }\n}\n');
  mkdirSync(join(home, '.claude'), { recursive: true });
  return home;
}

test('dry run changes nothing and lists every detected agent', () => {
  const home = fakeHome();
  const before = readFileSync(join(home, '.codex', 'config.toml'), 'utf8');
  const r = run(home);
  assert.equal(r.status, 0, r.stderr);
  for (const label of ['Claude Code', 'Codex CLI', 'GitHub Copilot / VS Code', 'Cursor', 'Gemini CLI']) assert.match(r.stdout, new RegExp(label.replace(/[/]/g, '.')));
  assert.match(r.stdout, /dry run/);
  assert.equal(readFileSync(join(home, '.codex', 'config.toml'), 'utf8'), before);
  assert.equal(existsSync(join(home, '.agents')), false);
  rmSync(home, { recursive: true, force: true });
});

test('apply installs for all agents, keeps existing settings, re-run is idempotent, uninstall reverts', () => {
  const home = fakeHome();
  const r = run(home, '--apply');
  assert.equal(r.status, 0, r.stdout + r.stderr);

  // skills (open Agent Skills format) in each agent's folder
  for (const dir of [join(home, '.claude', 'skills'), join(home, '.agents', 'skills'), join(home, '.cursor', 'skills')]) {
    assert.equal(readFileSync(join(dir, 'consensus-room', 'SKILL.md'), 'utf8'), readFileSync(SKILL, 'utf8'));
  }
  // Codex TOML: ours added, other table and top-level key kept, approvals not pre-trusted
  const toml = readFileSync(join(home, '.codex', 'config.toml'), 'utf8');
  assert.match(toml, /model = "some-model"/);
  assert.match(toml, /\[mcp_servers\.other\]/);
  assert.match(toml, /\[mcp_servers\.consensus-room\]\ncommand = "node"\nargs = \[".*agent-mode\/mcp-server\/src\/server\.js"\]/);
  assert.match(toml, /# default_tools_approval_mode/);
  // JSON configs merged
  const cursor = JSON.parse(readFileSync(join(home, '.cursor', 'mcp.json'), 'utf8'));
  assert.ok(cursor.mcpServers.other && cursor.mcpServers['consensus-room'].command === 'node');
  const vscode = JSON.parse(readFileSync(join(home, 'vscode-user', 'mcp.json'), 'utf8'));
  assert.ok(vscode.servers.other && vscode.servers['consensus-room'].type === 'stdio');
  const gemini = JSON.parse(readFileSync(join(home, '.gemini', 'settings.json'), 'utf8'));
  assert.equal(gemini.theme, 'dark');
  assert.match(gemini.mcpServers['consensus-room'].args[0], /server\.js$/);
  const md = readFileSync(join(home, '.gemini', 'GEMINI.md'), 'utf8');
  assert.match(md, /^# My own notes/);
  assert.match(md, /consensus-room:start[\s\S]*Design the panel[\s\S]*consensus-room:end/);
  assert.doesNotMatch(md, /^name: consensus-room/m, 'frontmatter must not leak into instructions');
  // backups written
  assert.ok(readdirSync(join(home, '.codex')).some(f => f.startsWith('config.toml.bak-')));

  // re-run: no duplicates
  assert.equal(run(home, '--apply').status, 0);
  const toml2 = readFileSync(join(home, '.codex', 'config.toml'), 'utf8');
  assert.equal(toml2.split('[mcp_servers.consensus-room]').length - 1, 1);
  assert.equal(readFileSync(join(home, '.gemini', 'GEMINI.md'), 'utf8').split('consensus-room:start').length - 1, 1);

  // trust-codex flips the approval line
  assert.equal(run(home, '--apply', '--agents=codex', '--trust-codex').status, 0);
  assert.match(readFileSync(join(home, '.codex', 'config.toml'), 'utf8'), /\ndefault_tools_approval_mode = "approve"/);

  // uninstall removes exactly ours
  assert.equal(run(home, '--apply', '--uninstall').status, 0);
  const toml3 = readFileSync(join(home, '.codex', 'config.toml'), 'utf8');
  assert.doesNotMatch(toml3, /consensus-room/);
  assert.match(toml3, /\[mcp_servers\.other\]/);
  assert.equal(existsSync(join(home, '.agents', 'skills', 'consensus-room')), false);
  assert.equal(existsSync(join(home, '.cursor', 'skills', 'consensus-room')), false);
  assert.equal(JSON.parse(readFileSync(join(home, '.cursor', 'mcp.json'), 'utf8')).mcpServers['consensus-room'], undefined);
  const md3 = readFileSync(join(home, '.gemini', 'GEMINI.md'), 'utf8');
  assert.doesNotMatch(md3, /consensus-room/);
  assert.match(md3, /Keep answers short\./);
  rmSync(home, { recursive: true, force: true });
});

test('--agents limits the install to the named agents', () => {
  const home = fakeHome();
  assert.equal(run(home, '--apply', '--agents=cursor').status, 0);
  assert.ok(existsSync(join(home, '.cursor', 'skills', 'consensus-room', 'SKILL.md')));
  assert.equal(existsSync(join(home, '.agents')), false);
  assert.doesNotMatch(readFileSync(join(home, '.codex', 'config.toml'), 'utf8'), /consensus-room/);
  rmSync(home, { recursive: true, force: true });
});

test('plain instructions file stays in sync with SKILL.md', () => {
  const home = fakeHome();
  run(home); // regenerates agent-mode/instructions/consensus-room.md
  const instr = readFileSync(resolve(here, '..', '..', 'instructions', 'consensus-room.md'), 'utf8');
  const body = readFileSync(SKILL, 'utf8').replace(/\r/g, '').replace(/^---\n[\s\S]*?\n---\n+/, '').trim();
  assert.ok(instr.includes(body));
  rmSync(home, { recursive: true, force: true });
});
