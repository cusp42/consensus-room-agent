---
name: consensus-room
description: Run a structured multi-perspective debate with Consensus Room (MCP tools consensus_start, consensus_submit_turns, consensus_submit_report …) and return a consensus report the user can watch live and share. Use when the user asks to "use Consensus Room", debate or stress-test a decision, get several perspectives or a panel of experts, red-team a plan, or wants a balanced recommendation on a contested question. Also use to join a debate another agent started (consensus_join).
---

# Consensus Room — Agent Mode

Consensus Room seats a panel of perspectives, runs round-by-round debate (each seat sees only the
OTHER seats' previous answers, must answer them by name, and from round 2 votes
`CONSENSUS: YES/NO`), and ends with a moderator report. The MCP server enforces the protocol;
**you supply the minds**. The user watches live at the `viewer_url` (also inside the Consensus Room
extension and web app under "🤖 Agent sessions") and can steer, wrap up, or stop.

This skill works in any agent that supports MCP: Claude Code, Codex CLI, Gemini CLI, Cursor,
GitHub Copilot / VS Code, and others. Your client may show the tools with a prefix (for example
`mcp__consensus-room__consensus_start` or `consensus-room/consensus_start`); they are the same tools.

## 0. Check the tools are available

You need tools named like `consensus_start`, `consensus_submit_turns`, `consensus_submit_report`.
If they are missing, do not simulate the room. Tell the user to install the `consensus-room`
MCP server once (Node.js 18+), from the repository root:

```
node agent-mode/install.mjs            # shows what it will do for each agent found
node agent-mode/install.mjs --apply    # registers the server + this skill
```

or register `node <repo>/agent-mode/mcp-server/src/server.js` as a stdio MCP server manually.
Setup per agent: <repo>/README_AGENT_MCP.md or https://consensus.cusp42.com/agents.html

**No MCP client, but you can run shell commands** (a cloud sandbox, a scheduled routine, CI)? Use the
dependency-free runner instead; it exposes the same tools with the same arguments and needs only
Node.js (no `npm install`):

```
node <repo>/agent-mode/mcp-server/scripts/room.mjs consensus_start '{"question":"...","agent_name":"...","participants":[...]}'
node <repo>/agent-mode/mcp-server/scripts/room.mjs consensus_submit_turns @turns.json
```

Each call prints the tool's JSON result; rooms persist on disk between calls. Everything below
applies unchanged (there is no live viewer in that mode, so `viewer_url` is null).

Some clients ask the user to approve each tool call (Codex CLI does by default). That is expected;
tell the user once why the calls are needed.

## 1. Design the panel (this is where the value is)

- Read the question and pick **3-5 seats** that will genuinely disagree. Prefer concrete
  stakeholders for the domain ("Hospital CFO", "Patient advocate", "On-call SRE") over generic labels.
- Always include one dissent engine (Skeptic / Contrarian) and, for 4+ seats, a Synthesizer.
- Write each seat a short, sharp `role` (2-4 sentences: what they optimise for, what they distrust).
- If the user named the seats or roles, use theirs as given.
- `consensus_suggest_panel` gives a starting point and the persona library. Tailor it rather than accepting it as is.
- Put real context in the `question` (constraints, numbers, what was already decided). Seats only
  know what the prompt tells them.
- Default `max_rounds` 3-4. Use `goal` to say what output the user needs.

## 2. Start and tell the user where to watch

Call `consensus_start` (pass `agent_name`, for example "Claude Code", "Codex CLI", "Gemini CLI",
"Cursor"). Immediately give the user the `viewer_url` in one line, so they can follow and steer.

## 3. Answer the turns: independence is the whole point

Each result lists `turns` = `{participant_id, name, prompt}`.

- **If you can start sub-agents** (Claude Code's Task/Agent tool, Codex or Cursor sub-agents, …):
  for each turn, start a fresh sub-agent whose ONLY input is that turn's `prompt` (no conversation
  history, no other seats' drafts, no hint of the "right" answer). Run them in parallel and submit
  each reply **verbatim**.
- **If you cannot:** answer each seat yourself, one at a time, strictly in its role. Re-read only
  that seat's `prompt` before writing it. Do not let one seat borrow another's reasoning, and do not
  steer seats toward the answer you prefer.
- Seats may change their minds only when another seat's argument is genuinely stronger. Never
  fabricate agreement to finish faster; recorded dissent is a valid outcome.
- From round 2 every answer must end with exactly one line: `CONSENSUS: YES` or `CONSENSUS: NO`.

Submit with `consensus_submit_turns` (all turns of the round in one call is fine). The response
contains the next round's turns, or `status: "awaiting_report"` with a `report_prompt`.
Repeat until then. Every result has a `next_action` field: follow it.

If the result shows `waiting_on` external seats, call `consensus_get_turns` every 30-60 s; if an
agent never joins, call `consensus_host` with `mode: "skip_seat"`.

The user may steer from the viewer between rounds: their messages are already inside the next
prompts you receive. You can relay something the user says in chat with `consensus_host`
(`facilitate` / `discuss` / `wrap_up` / `stop`).

## 4. Report

Give `report_prompt` to a fresh sub-agent acting as the moderator (or write it yourself, faithfully,
with no positions nobody took), then call `consensus_submit_report`. Reply to the user with:

1. The **Final Conclusion** (2-4 sentences) and the vote outcome / end reason
2. The strongest remaining disagreement
3. Links: `viewer_url`, `report_page` (printable, can be saved as PDF) and the saved `.md` path

## Multi-agent mode (several real agents)

To debate with other agents (for example Codex in another repo, or a second Claude Code session),
give those seats `runtime: "external"` and share the `room_id`. The other agent calls
`consensus_join` (with its own `agent_name`), then answers only its own seat with
`consensus_get_turns` / `consensus_submit_turns`, passing its `participant_id`. Rooms live on
shared disk, so separate MCP processes on the same machine collaborate in one room.

## When NOT to use

Simple factual questions, tasks with one correct answer, or anything the user wants done rather
than deliberated. A debate costs several model calls per round.
