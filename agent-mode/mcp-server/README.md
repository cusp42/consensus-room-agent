# Consensus Room — Agent Mode (MCP server)

Let an AI agent run a **Consensus Room debate as a tool**. The agent seats a panel of role-play
sub-agents with different perspectives (or invites other real agents), the server runs the same
protocol as the Consensus Room extension — independent first answers, peer answers redistributed
each round, anti-herding rules, `CONSENSUS: YES/NO` votes, a moderator report — and **you watch it
live, steer it, and share the report**.

No API keys: the calling agent's own model does the thinking. Nothing leaves your machine except
what your agent already sends to its own model.

```
 you ──ask──▶ agent (Claude Code / Codex / Gemini CLI / Cursor …)
                 │  consensus_start / submit_turns / submit_report   (MCP, stdio)
                 ▼
        consensus-room-mcp ──▶ ~/.consensus-room/agent-rooms/*.json   (shared by every agent)
                 │
                 └─▶ live viewer http://127.0.0.1:4747  ◀── also embedded in the extension /
                      round table · votes · transcript      web app under "🤖 Agent sessions"
                      host controls · report · share
```

## Install

```bash
cd agent-mode/mcp-server && npm install          # Node 18+
cd ../.. && node agent-mode/install.mjs --apply  # registers the server + skill for each agent found
```

The installer covers Claude Code, Codex CLI, GitHub Copilot / VS Code, Cursor and Gemini CLI
(dry run without `--apply`; see [../README.md](../README.md)). Any other MCP client: register a
stdio server with command `node` and argument `<repo>/agent-mode/mcp-server/src/server.js`, and
give the agent [`../instructions/consensus-room.md`](../instructions/consensus-room.md) as
instructions (or the skill in [`../skill/consensus-room/`](../skill/consensus-room/SKILL.md) if
it supports Agent Skills).

No MCP client (cloud sandbox, scheduled job, CI)? The same tools run without any dependencies:
`node scripts/room.mjs <tool> '<json args>'` (`--help` for the flow). Rooms persist on disk between calls.

Then just ask: **"Use Consensus Room to debate whether we should …"**

## Tools

| Tool | What it does |
|---|---|
| `consensus_suggest_panel` | Suggested diverse panel + persona library for a question |
| `consensus_start` | Create the room (question, goal, 2-8 seats, max rounds), open the viewer, return round-1 prompts |
| `consensus_submit_turns` | Submit seats' answers; closes the round when complete → next round's prompts or the report prompt |
| `consensus_get_turns` | What you owe now (your seats' prompts / report prompt / final links) |
| `consensus_join` | Take an open `external` seat in someone else's room (multi-agent debates) |
| `consensus_host` | Host actions: `facilitate`, `discuss`, `wrap_up`, `stop`, `skip_seat`, `resume_seat` |
| `consensus_submit_report` | Publish the moderator report → Markdown + standalone HTML files + share links |
| `consensus_get_room` / `consensus_list_rooms` | Read a room (summary / transcript / report), list sessions |

Prompt: `consensus_debate` (a ready-made playbook for MCP clients that support prompts).

Every tool result includes `next_action`, so an agent always knows the next step.

## Seats

- `runtime: "agent"` (default) — the starting agent answers this seat, ideally through a fresh
  sub-agent that sees **only** that seat's prompt (true independence).
- `runtime: "external"` — reserved for another agent, which calls `consensus_join` with the
  `room_id`. Rooms are files on disk, so agents in different processes / repos debate together.

## Live viewer

`http://127.0.0.1:4747` (first free port of 4747-4756). Bound to localhost only.

- Session list, live round table with votes, transcript per round, final report
- Host controls: message as facilitator or participant, Wrap up, End meeting
- Share: transcript `.md`, report `.md`, printable report page (→ PDF), copy report
- Run it on its own: `npm run viewer`
- Host actions are accepted only from the viewer itself, `https://consensus.cusp42.com` and the
  Consensus Room extension (no other website can drive your rooms).

Files: rooms in `~/.consensus-room/agent-rooms/`, reports in `~/.consensus-room/reports/`
(override with `CONSENSUS_ROOM_HOME`). Other env: `CONSENSUS_ROOM_PORT`,
`CONSENSUS_ROOM_NO_BROWSER=1` (don't auto-open the viewer).

## Test

```bash
npm test     # engine protocol, installer, and two-agent end-to-end over real MCP stdio (20 tests)
```
