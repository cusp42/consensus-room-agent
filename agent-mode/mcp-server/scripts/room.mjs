#!/usr/bin/env node
// Consensus Room runner — the same consensus_* tools as the MCP server, with
// NO dependencies (no npm install). For cloud sandboxes, scheduled routines,
// CI, or any agent that can run a shell command but has no MCP client.
//
//   node agent-mode/mcp-server/scripts/room.mjs <tool> '<json args>'
//   node agent-mode/mcp-server/scripts/room.mjs <tool> @args.json
//   echo '<json args>' | node agent-mode/mcp-server/scripts/room.mjs <tool> -
//   node agent-mode/mcp-server/scripts/room.mjs --help
//
// Prints the tool's JSON result on stdout (exit 0) or {"error": "..."} (exit 1).
// Rooms are saved under ~/.consensus-room/ (override: CONSENSUS_ROOM_HOME), so
// a debate can span many separate calls. Flow and arguments are identical to
// the MCP tools; see agent-mode/skill/consensus-room/SKILL.md.
import { readFileSync } from 'node:fs';
import { createTools, TOOL_NAMES } from '../src/tools.js';

const [name, raw] = process.argv.slice(2);
if (!name || name === '--help' || name === '-h' || name === '--list') {
  console.log([
    'Consensus Room runner (no dependencies). Usage:',
    "  node room.mjs <tool> '<json args>'   |   node room.mjs <tool> @file.json   |   ... | node room.mjs <tool> -",
    '',
    'Tools: ' + TOOL_NAMES.join(', '),
    '',
    'Typical flow:',
    "  consensus_start         {\"question\":\"...\",\"agent_name\":\"...\",\"max_rounds\":3,\"participants\":[{\"name\":\"Skeptic\",\"role\":\"...\"}, ...]}",
    '  consensus_submit_turns  {"room_id":"cr-...","turns":[{"participant_id":"...","text":"..."}]}   (repeat per round)',
    '  consensus_submit_report {"room_id":"cr-...","report_markdown":"## Final Conclusion ..."}',
    '  consensus_get_room      {"room_id":"cr-...","format":"transcript"}'
  ].join('\n'));
  process.exit(0);
}

const tools = createTools(); // no live viewer in a one-shot process
if (!tools[name]) {
  console.log(JSON.stringify({ error: `unknown tool "${name}". Tools: ${TOOL_NAMES.join(', ')}` }));
  process.exit(1);
}

let text = raw ?? '{}';
if (text === '-') text = readFileSync(0, 'utf8');
else if (text.startsWith('@')) text = readFileSync(text.slice(1), 'utf8');

try {
  const args = JSON.parse(text || '{}');
  const out = await tools[name](args);
  console.log(JSON.stringify(out, null, 2));
} catch (error) {
  console.log(JSON.stringify({ error: error.message || String(error) }));
  process.exit(1);
}
