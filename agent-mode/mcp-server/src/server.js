#!/usr/bin/env node
// Consensus Room — Agent Mode MCP server (stdio).
//
// Lets an AI agent (Claude Code, Codex, Gemini CLI, Cursor, …) run a
// structured multi-perspective debate as a tool:
//   1. consensus_start      — pose the question, seat a panel of role-play
//                             sub-agents (and/or open seats for other agents)
//   2. consensus_submit_turns — answer each seat's prompt (ideally one isolated
//                             sub-agent per seat); the room redistributes peer
//                             answers round by round and tracks CONSENSUS votes
//   3. consensus_submit_report — the moderator's report → shareable files
// The human watches live at http://127.0.0.1:4747 (also embedded in the
// Consensus Room extension / web app) and can steer, wrap up, or stop.
//
// Run: node src/server.js            (MCP over stdio)
//      node src/server.js --viewer-only   (just the live viewer)
import { spawn } from 'node:child_process';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { MAX_SEATS, MIN_SEATS, MAX_ROUNDS_CAP } from './engine.js';
import { ensureViewer } from './viewer.js';
import { createTools } from './tools.js';

const VERSION = '0.1.0';

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

function openInBrowser(url) {
  if (!url || process.env.CONSENSUS_ROOM_NO_BROWSER) return;
  try {
    const [cmd, args] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]]
      : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
    spawn(cmd, args, { detached: true, stdio: 'ignore' }).unref();
  } catch { /* headless: the URL is in the tool result */ }
}

function result(payload) {
  return { content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }] };
}

function failure(error) {
  return { isError: true, content: [{ type: 'text', text: `Error: ${error.message || error}` }] };
}

const tool = fn => async args => {
  try { return result(await fn(args)); } catch (error) { return failure(error); }
};

const seatSchema = z.object({
  name: z.string().min(1).max(60).describe('Display name, e.g. "Skeptic", "CFO", "Claude Code (repo owner)"'),
  role: z.string().max(1500).optional().describe('Role / persona instructions for this seat. Omit to use the library persona with the same name.'),
  runtime: z.enum(['agent', 'external']).optional().describe('"agent" (default): you answer this seat via a role-play sub-agent. "external": reserve the seat for ANOTHER agent that joins with consensus_join.'),
  model: z.string().max(80).optional().describe('Optional label of the model/agent behind the seat, shown in the report')
});

// ---------------------------------------------------------------------------
// server
// ---------------------------------------------------------------------------

export function buildServer() {
  const server = new McpServer({ name: 'consensus-room', version: VERSION }, {
    instructions: [
      'Consensus Room runs a structured, multi-perspective debate and returns a consensus report.',
      'Use it when the user wants several perspectives, a debate, a stress-test of a decision, or a balanced recommendation.',
      'Flow: (optional) consensus_suggest_panel → consensus_start → loop { answer the returned turns (one isolated sub-agent per seat when possible) → consensus_submit_turns } until status is awaiting_report → write the report from report_prompt → consensus_submit_report.',
      'Always tell the user the viewer_url so they can watch live, steer, and share. Never fabricate a seat\'s answer from another seat\'s reasoning.'
    ].join(' ')
  });
  const T = createTools({ getViewer: ensureViewer, openBrowser: openInBrowser });

  server.registerTool('consensus_suggest_panel', {
    title: 'Suggest a debate panel',
    description: 'Suggest a diverse panel of role-play personas for a question, and list the full persona library. Tailor the result: rename seats, rewrite roles for the domain, or invent new stakeholders — diversity of viewpoint matters more than the presets.',
    inputSchema: {
      question: z.string().min(3).describe('The question to be debated'),
      size: z.number().int().min(MIN_SEATS).max(MAX_SEATS).optional().describe('Number of seats (default 4)')
    },
    annotations: { readOnlyHint: true }
  }, tool(args => T.consensus_suggest_panel(args)));

  server.registerTool('consensus_start', {
    title: 'Start a Consensus Room debate',
    description: 'Create a debate room with a question and a panel (2-8 seats), open the live viewer, and return round 1 turns: one prompt per seat to answer independently. Seats with runtime "external" are left open for other agents to join.',
    inputSchema: {
      question: z.string().min(3).max(6000).describe('The seed question for the debate, with any context the panel needs'),
      topic: z.string().max(120).optional().describe('Short title (defaults to the start of the question)'),
      goal: z.string().max(600).optional().describe('What the host wants out of it, e.g. "a go/no-go recommendation with conditions"'),
      participants: z.array(seatSchema).min(MIN_SEATS).max(MAX_SEATS).optional().describe('The panel. Omit to use consensus_suggest_panel\'s default for this question.'),
      max_rounds: z.number().int().min(1).max(MAX_ROUNDS_CAP).optional().describe('Round cap (default 4). The debate ends earlier when every seat votes CONSENSUS: YES.'),
      moderator: z.string().optional().describe('Seat name that writes the final report (default: first agent seat)'),
      agent_name: z.string().max(60).optional().describe('Your name as the running agent, e.g. "Claude Code"'),
      host_name: z.string().max(60).optional().describe('How to address the human host in the transcript'),
      open_viewer: z.boolean().optional().describe('Open the live viewer in the user\'s browser (default true)')
    }
  }, tool(args => T.consensus_start(args)));

  server.registerTool('consensus_submit_turns', {
    title: 'Submit seat answers',
    description: 'Submit one or more seats\' answers for the current round. When every active seat has answered, the round closes: the room checks consensus, then returns the next round\'s turns (each seat now sees the OTHER seats\' answers) or the moderator report prompt.',
    inputSchema: {
      room_id: z.string(),
      turns: z.array(z.object({
        participant_id: z.string(),
        text: z.string().min(1).max(20000).describe('The seat\'s full answer. From round 2 it must end with "CONSENSUS: YES" or "CONSENSUS: NO".')
      })).min(1).max(MAX_SEATS),
      agent_name: z.string().max(60).optional()
    }
  }, tool(args => T.consensus_submit_turns(args)));

  server.registerTool('consensus_get_turns', {
    title: 'Get pending turns',
    description: 'Get the current state and what you owe: the pending seat prompts (for your agent seats, or for one participant_id if you joined an external seat), the report prompt once the debate ended, or the final links.',
    inputSchema: { room_id: z.string(), participant_id: z.string().optional().describe('Your seat, if you joined as an external agent') },
    annotations: { readOnlyHint: true }
  }, tool(args => T.consensus_get_turns(args)));

  server.registerTool('consensus_join', {
    title: 'Join a debate as an external agent',
    description: 'Take an open "external" seat in a room another agent started, so several real agents can debate together. Returns your seat and its pending prompt.',
    inputSchema: {
      room_id: z.string(),
      agent_name: z.string().min(1).max(60).describe('Your name, e.g. "Codex" or "Claude Code (backend repo)"'),
      participant_id: z.string().optional().describe('Which open seat (default: the first open one)')
    }
  }, tool(args => T.consensus_join(args)));

  server.registerTool('consensus_host', {
    title: 'Host action',
    description: 'Act as (or relay) the human host: "facilitate" (steer the next round), "discuss" (add a host opinion as another voice), "wrap_up" (next round is final), "stop" (end now and go to the report), "skip_seat" / "resume_seat" (take a seat offline or back).',
    inputSchema: {
      room_id: z.string(),
      mode: z.enum(['facilitate', 'discuss', 'wrap_up', 'stop', 'skip_seat', 'resume_seat']),
      message: z.string().max(4000).optional(),
      participant_id: z.string().optional()
    }
  }, tool(args => T.consensus_host(args)));

  server.registerTool('consensus_submit_report', {
    title: 'Publish the final report',
    description: 'Submit the moderator\'s Markdown report (the sections requested in report_prompt). The room wraps it with the standard header (question, stats, votes) and footer, saves Markdown + standalone HTML files, and returns the share links.',
    inputSchema: { room_id: z.string(), report_markdown: z.string().min(200).max(60000) }
  }, tool(args => T.consensus_submit_report(args)));

  server.registerTool('consensus_get_room', {
    title: 'Read a room',
    description: 'Read a room: "summary" (state + votes), "transcript" (full Markdown transcript), or "report" (final report Markdown).',
    inputSchema: { room_id: z.string(), format: z.enum(['summary', 'transcript', 'report']).optional() },
    annotations: { readOnlyHint: true }
  }, tool(args => T.consensus_get_room(args)));

  server.registerTool('consensus_list_rooms', {
    title: 'List rooms',
    description: 'List recent Consensus Room agent sessions on this machine (newest first).',
    inputSchema: { limit: z.number().int().min(1).max(50).optional() },
    annotations: { readOnlyHint: true }
  }, tool(args => T.consensus_list_rooms(args)));

  server.registerPrompt('consensus_debate', {
    title: 'Run a Consensus Room debate',
    description: 'Playbook: debate a question with a tailored role-play panel and return the consensus report.',
    argsSchema: { question: z.string().describe('What to debate'), seats: z.string().optional().describe('Optional comma-separated roles') }
  }, ({ question, seats }) => ({
    messages: [{
      role: 'user',
      content: {
        type: 'text',
        text: [
          `Use the Consensus Room tools to debate this question: ${question}`,
          seats ? `Seat these roles: ${seats}.` : 'Design a 4-seat panel tailored to the question (call consensus_suggest_panel for ideas; include a skeptic and a synthesizer).',
          'Call consensus_start, share the viewer_url with me, then answer every turn through one isolated sub-agent per seat (only that seat\'s prompt as context), submit with consensus_submit_turns, and repeat until the report prompt arrives.',
          'Write the report as the moderator, submit it with consensus_submit_report, then give me the Final Conclusion, the vote outcome, and the report link.'
        ].join('\n')
      }
    }]
  }));

  return server;
}

// ---------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------

const isMain = process.argv[1] && import.meta.url.toLowerCase().endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop().toLowerCase());
if (isMain) {
  if (process.argv.includes('--viewer-only')) {
    const viewer = await ensureViewer();
    if (!viewer) { console.error('Could not start the viewer (ports 4747-4756 busy).'); process.exit(1); }
    console.log(`Consensus Room agent viewer: ${viewer.url}${viewer.owned ? '' : ' (already running in another process)'}`);
    if (viewer.owned) viewer.server.ref(); else process.exit(0);
  } else {
    const server = buildServer();
    await server.connect(new StdioServerTransport());
    // Warm the viewer so the URL is live before the first debate. It lives as
    // long as this MCP session; afterwards another session (or
    // `--viewer-only`) serves the same rooms, and the report files on disk
    // stay shareable regardless.
    ensureViewer().catch(() => {});
  }
}
