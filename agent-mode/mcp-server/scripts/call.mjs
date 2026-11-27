// Call one Consensus Room MCP tool over real stdio and print the result —
// handy for scripting / manual agent runs and for testing the server.
// Usage: node scripts/call.mjs <tool_name> <args.json | '{"inline":"json"}'>
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const [name, raw = '{}'] = process.argv.slice(2);
if (!name) { console.error('usage: node scripts/call.mjs <tool> <args.json|json>'); process.exit(2); }
const args = JSON.parse(existsSync(raw) ? readFileSync(raw, 'utf8') : raw);
const server = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'server.js');
const client = new Client({ name: 'consensus-room-cli', version: '1.0.0' });
await client.connect(new StdioClientTransport({ command: process.execPath, args: [server], env: { ...process.env, CONSENSUS_ROOM_NO_BROWSER: '1' } }));
const result = await client.callTool({ name, arguments: args });
console.log(result.content.map(c => c.text).join('\n'));
await client.close();
process.exit(result.isError ? 1 : 0);
