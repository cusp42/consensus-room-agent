#!/usr/bin/env node
// Consensus Room — Agent Mode installer for several AI agents at once.
//
//   node agent-mode/install.mjs                     show the plan for every agent found (dry run)
//   node agent-mode/install.mjs --apply             do it
//   node agent-mode/install.mjs --apply --agents codex,cursor
//   node agent-mode/install.mjs --apply --uninstall
//   node agent-mode/install.mjs --apply --trust-codex   also pre-approve the tools in Codex
//
// For each agent it registers the MCP server (agent-mode/mcp-server/src/server.js) and installs
// the playbook: the Agent Skill (SKILL.md, an open standard) where the agent supports skills, a
// plain instructions block where it does not. Config files are merged, never replaced, and backed
// up first (<file>.bak-<timestamp>). Re-running is safe; --uninstall removes exactly what it added.
//
// Locations (checked 2026-11):
//   Claude Code   skill ~/.claude/skills/            MCP via `claude mcp add --scope user`
//   Codex CLI     skill ~/.agents/skills/            MCP [mcp_servers.consensus-room] in ~/.codex/config.toml
//   Copilot/VSCode skill ~/.agents/skills/ (shared)  MCP "servers" in VS Code's user mcp.json
//   Cursor        skill ~/.cursor/skills/            MCP "mcpServers" in ~/.cursor/mcp.json
//   Gemini CLI    block in ~/.gemini/GEMINI.md       MCP "mcpServers" in ~/.gemini/settings.json
import { existsSync, mkdirSync, readFileSync, writeFileSync, copyFileSync, cpSync, rmSync, readdirSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { homedir, platform } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const here = dirname(fileURLToPath(import.meta.url));
const SERVER = resolve(here, 'mcp-server', 'src', 'server.js').replace(/\\/g, '/');
const SKILL_DIR = resolve(here, 'skill', 'consensus-room');
const INSTRUCTIONS = resolve(here, 'instructions', 'consensus-room.md');
const NAME = 'consensus-room';
const HOME = process.env.CONSENSUS_ROOM_INSTALL_HOME || homedir();
const BLOCK_START = '<!-- consensus-room:start (managed by agent-mode/install.mjs) -->';
const BLOCK_END = '<!-- consensus-room:end -->';

const args = process.argv.slice(2);
const flag = f => args.includes(f);
const APPLY = flag('--apply');
const UNINSTALL = flag('--uninstall');
const TRUST_CODEX = flag('--trust-codex');
const NO_CLI = flag('--no-cli') || !!process.env.CONSENSUS_ROOM_INSTALL_HOME; // tests never touch real CLIs
const only = (args.find(a => a.startsWith('--agents=')) || '').slice(9).split(',').filter(Boolean);
if (flag('--help') || flag('-h')) {
  console.log(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1, 9).map(l => l.replace(/^\/\/ ?/, '')).join('\n'));
  process.exit(0);
}

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
function backup(file) { if (existsSync(file)) copyFileSync(file, `${file}.bak-${stamp}`); }
function hasCli(cmd) {
  if (NO_CLI) return false;
  const r = spawnSync(platform() === 'win32' ? 'where' : 'which', [cmd], { encoding: 'utf8' });
  return r.status === 0;
}
function runCli(cmd, cliArgs) {
  const r = spawnSync(cmd, cliArgs, { encoding: 'utf8', shell: platform() === 'win32' });
  return { ok: r.status === 0, out: `${r.stdout || ''}${r.stderr || ''}`.trim() };
}
function readJson(file) {
  if (!existsSync(file)) return {};
  const raw = readFileSync(file, 'utf8').trim();
  if (!raw) return {};
  try { return JSON.parse(raw); } catch {
    // tolerate // comments (VS Code style) — strip whole-line comments only
    return JSON.parse(raw.split('\n').filter(l => !/^\s*\/\//.test(l)).join('\n'));
  }
}
function writeJson(file, data) {
  mkdirSync(dirname(file), { recursive: true });
  backup(file);
  writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
}
function copySkill(target) {
  mkdirSync(dirname(target), { recursive: true });
  rmSync(target, { recursive: true, force: true });
  cpSync(SKILL_DIR, target, { recursive: true });
}
function removeSkill(target) {
  if (existsSync(join(target, 'SKILL.md')) && readFileSync(join(target, 'SKILL.md'), 'utf8').includes(`name: ${NAME}`)) {
    rmSync(target, { recursive: true, force: true });
    return true;
  }
  return false;
}
function vscodeUserDir() {
  if (process.env.CONSENSUS_ROOM_INSTALL_HOME) return join(HOME, 'vscode-user');
  if (platform() === 'win32') return join(process.env.APPDATA || join(HOME, 'AppData', 'Roaming'), 'Code', 'User');
  if (platform() === 'darwin') return join(HOME, 'Library', 'Application Support', 'Code', 'User');
  return join(HOME, '.config', 'Code', 'User');
}
const tomlStr = s => JSON.stringify(s); // TOML basic strings accept JSON escapes for paths

// Codex config.toml: replace or append our [mcp_servers.consensus-room] table.
function codexToml(text, remove) {
  const header = `[mcp_servers.${NAME}]`;
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex(l => l.trim() === header);
  if (start >= 0) {
    let end = start + 1;
    while (end < lines.length && !/^\s*\[/.test(lines[end])) end++;
    // also drop sub-tables like [mcp_servers.consensus-room.env]
    while (end < lines.length && lines[end].trim().startsWith(`[mcp_servers.${NAME}.`)) {
      end++;
      while (end < lines.length && !/^\s*\[/.test(lines[end])) end++;
    }
    lines.splice(start, end - start);
  }
  let out = lines.join('\n').replace(/\n{3,}$/, '\n\n');
  if (!remove) {
    out = `${out.replace(/\s*$/, '')}\n\n${header}\ncommand = "node"\nargs = [${tomlStr(SERVER)}]\n${TRUST_CODEX ? '' : '# '}default_tools_approval_mode = "approve"   # uncomment to skip per-call approval prompts\n`;
  }
  return out;
}

// ---------------------------------------------------------------------------
// agents
// ---------------------------------------------------------------------------
const AGENTS = [
  {
    id: 'claude', label: 'Claude Code',
    detect: () => hasCli('claude') || existsSync(join(HOME, '.claude')),
    actions: () => {
      const skill = join(HOME, '.claude', 'skills', NAME);
      const list = [];
      if (hasCli('claude')) {
        list.push(UNINSTALL
          ? { desc: `claude mcp remove --scope user ${NAME}`, run: () => runCli('claude', ['mcp', 'remove', '--scope', 'user', NAME]) }
          : { desc: `claude mcp add --scope user ${NAME} -- node "${SERVER}"`, run: () => { runCli('claude', ['mcp', 'remove', '--scope', 'user', NAME]); return runCli('claude', ['mcp', 'add', '--scope', 'user', NAME, '--', 'node', platform() === 'win32' ? `"${SERVER}"` : SERVER]); } });
      } else {
        list.push({ desc: `(claude CLI not found) run yourself: claude mcp add --scope user ${NAME} -- node "${SERVER}"`, run: () => ({ ok: true, out: 'manual step' }) });
      }
      list.push(UNINSTALL
        ? { desc: `remove skill ${skill}`, run: () => ({ ok: true, out: removeSkill(skill) ? 'removed' : 'not present' }) }
        : { desc: `install skill -> ${skill}`, run: () => { copySkill(skill); return { ok: true }; } });
      return list;
    }
  },
  {
    id: 'codex', label: 'Codex CLI',
    detect: () => hasCli('codex') || existsSync(join(HOME, '.codex')),
    actions: () => {
      const cfg = join(HOME, '.codex', 'config.toml');
      const skill = join(HOME, '.agents', 'skills', NAME);
      return [
        { desc: `${UNINSTALL ? 'remove' : 'add/update'} [mcp_servers.${NAME}] in ${cfg}${TRUST_CODEX && !UNINSTALL ? ' (tools pre-approved)' : ''}`,
          run: () => { mkdirSync(dirname(cfg), { recursive: true }); const text = existsSync(cfg) ? readFileSync(cfg, 'utf8') : ''; backup(cfg); writeFileSync(cfg, codexToml(text, UNINSTALL)); return { ok: true }; } },
        UNINSTALL
          ? { desc: `remove skill ${skill}`, run: () => ({ ok: true, out: removeSkill(skill) ? 'removed' : 'not present' }) }
          : { desc: `install skill -> ${skill} (shared Agent Skills folder, also read by Copilot / VS Code)`, run: () => { copySkill(skill); return { ok: true }; } }
      ];
    }
  },
  {
    id: 'copilot', label: 'GitHub Copilot / VS Code',
    detect: () => existsSync(join(HOME, '.copilot')) || existsSync(vscodeUserDir()),
    actions: () => {
      const mcp = join(vscodeUserDir(), 'mcp.json');
      const skill = join(HOME, '.agents', 'skills', NAME);
      return [
        { desc: `${UNINSTALL ? 'remove' : 'add/update'} "servers.${NAME}" in ${mcp}`,
          run: () => { const j = readJson(mcp); j.servers = j.servers || {}; if (UNINSTALL) delete j.servers[NAME]; else j.servers[NAME] = { type: 'stdio', command: 'node', args: [SERVER] }; writeJson(mcp, j); return { ok: true }; } },
        UNINSTALL
          ? { desc: `remove skill ${skill}`, run: () => ({ ok: true, out: removeSkill(skill) ? 'removed' : 'not present' }) }
          : { desc: `install skill -> ${skill}`, run: () => { copySkill(skill); return { ok: true }; } }
      ];
    }
  },
  {
    id: 'cursor', label: 'Cursor',
    detect: () => existsSync(join(HOME, '.cursor')),
    actions: () => {
      const mcp = join(HOME, '.cursor', 'mcp.json');
      const skill = join(HOME, '.cursor', 'skills', NAME);
      return [
        { desc: `${UNINSTALL ? 'remove' : 'add/update'} "mcpServers.${NAME}" in ${mcp}`,
          run: () => { const j = readJson(mcp); j.mcpServers = j.mcpServers || {}; if (UNINSTALL) delete j.mcpServers[NAME]; else j.mcpServers[NAME] = { command: 'node', args: [SERVER] }; writeJson(mcp, j); return { ok: true }; } },
        UNINSTALL
          ? { desc: `remove skill ${skill}`, run: () => ({ ok: true, out: removeSkill(skill) ? 'removed' : 'not present' }) }
          : { desc: `install skill -> ${skill}`, run: () => { copySkill(skill); return { ok: true }; } }
      ];
    }
  },
  {
    id: 'gemini', label: 'Gemini CLI',
    detect: () => hasCli('gemini') || existsSync(join(HOME, '.gemini')),
    actions: () => {
      const settings = join(HOME, '.gemini', 'settings.json');
      const md = join(HOME, '.gemini', 'GEMINI.md');
      return [
        { desc: `${UNINSTALL ? 'remove' : 'add/update'} "mcpServers.${NAME}" in ${settings}`,
          run: () => { const j = readJson(settings); j.mcpServers = j.mcpServers || {}; if (UNINSTALL) delete j.mcpServers[NAME]; else j.mcpServers[NAME] = { command: 'node', args: [SERVER] }; writeJson(settings, j); return { ok: true }; } },
        { desc: `${UNINSTALL ? 'remove' : 'add/update'} the Consensus Room instructions block in ${md}`,
          run: () => {
            mkdirSync(dirname(md), { recursive: true });
            const text = existsSync(md) ? readFileSync(md, 'utf8') : '';
            const cleaned = text.replace(new RegExp(`\\n?${BLOCK_START.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[\\s\\S]*?${BLOCK_END}\\n?`), '\n').replace(/\n{3,}/g, '\n\n');
            backup(md);
            writeFileSync(md, UNINSTALL ? cleaned.replace(/^\n+/, '') : `${cleaned.replace(/\s*$/, '')}\n\n${BLOCK_START}\n${instructionsText()}\n${BLOCK_END}\n`.replace(/^\n+/, ''));
            return { ok: true };
          } }
      ];
    }
  }
];

// Plain-text playbook for agents without skill support = SKILL.md without its frontmatter.
export function instructionsText() {
  const skill = readFileSync(join(SKILL_DIR, 'SKILL.md'), 'utf8').replace(/\r/g, '');
  return skill.replace(/^---\n[\s\S]*?\n---\n+/, '').trim();
}

// ---------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // keep the plain instructions file in sync with SKILL.md (for AGENTS.md / rules files)
  mkdirSync(dirname(INSTRUCTIONS), { recursive: true });
  const generated = `<!-- Generated from agent-mode/skill/consensus-room/SKILL.md by agent-mode/install.mjs. Paste into AGENTS.md, GEMINI.md, .cursor/rules, .github/copilot-instructions.md or any agent's instructions. -->\n\n${instructionsText()}\n`;
  if (!existsSync(INSTRUCTIONS) || readFileSync(INSTRUCTIONS, 'utf8') !== generated) writeFileSync(INSTRUCTIONS, generated);

  if (!existsSync(resolve(here, 'mcp-server', 'node_modules', '@modelcontextprotocol'))) {
    console.log(`! MCP server dependencies are missing. Run first:  cd "${resolve(here, 'mcp-server')}" && npm install\n`);
  }
  const selected = AGENTS.filter(a => (only.length ? only.includes(a.id) : a.detect()));
  if (!selected.length) {
    console.log('No supported agent found. Use --agents=claude,codex,copilot,cursor,gemini to choose explicitly.');
    process.exit(0);
  }
  console.log(`${APPLY ? (UNINSTALL ? 'Uninstalling' : 'Installing') : 'Plan (dry run — add --apply to do it)'}: Consensus Room for ${selected.map(a => a.label).join(', ')}`);
  console.log(`MCP server: node "${SERVER}"\n`);
  let failed = 0;
  for (const agent of selected) {
    console.log(`${agent.label}`);
    for (const action of agent.actions()) {
      if (!APPLY) { console.log(`  · ${action.desc}`); continue; }
      try {
        const r = action.run() || { ok: true };
        console.log(`  ${r.ok ? '✓' : '✗'} ${action.desc}${r.out ? ` — ${r.out.split('\n')[0].slice(0, 120)}` : ''}`);
        if (!r.ok) failed++;
      } catch (error) {
        failed++;
        console.log(`  ✗ ${action.desc} — ${error.message}`);
      }
    }
  }
  if (APPLY && !UNINSTALL) {
    console.log('\nRestart each agent (or open a new session), then ask: "Use Consensus Room to debate …"');
    if (selected.some(a => a.id === 'codex') && !TRUST_CODEX) console.log('Codex asks you to approve each Consensus Room tool call; add --trust-codex to pre-approve them.');
    console.log(`Other agents: register  node "${SERVER}"  as a stdio MCP server and add ${INSTRUCTIONS.replace(/\\/g, '/')} to their instructions.`);
  }
  process.exit(failed ? 1 : 0);
}
