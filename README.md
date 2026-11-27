# Consensus Room — Agent Mode

> The Agent Mode part of [Consensus Room](https://consensus.cusp42.com) by CUSP42 Labs: an MCP server, a no-dependency runner, an agent skill and an installer, so AI agents (Claude Code, Codex CLI, GitHub Copilot / VS Code, Cursor, Gemini CLI, …) can run structured multi-perspective debates. The Chrome extension and web app live at https://consensus.cusp42.com.

Agent Mode lets an **AI agent** — Claude Code, Codex CLI, Gemini CLI, Cursor, or any MCP client —
run a Consensus Room debate as a tool. The agent seats a panel of different perspectives, the panel
debates round by round, and you get a consensus report you can watch live, steer, and share.

- [Why Agent Mode](#why-agent-mode)
- [How it works](#how-it-works)
- [Who decides the roles](#who-decides-the-roles)
- [Set it up (step by step)](#set-it-up-step-by-step)
- [Run your first debate](#run-your-first-debate)
- [Watch, steer and share](#watch-steer-and-share)
- [Debate with several real agents](#debate-with-several-real-agents)
- [Tool reference](#tool-reference)
- [Troubleshooting](#troubleshooting)
- [FAQ](#faq)

---

## Why Agent Mode

A single model answering alone has blind spots and tends to agree with itself. Consensus Room's
method — independent first answers, then rounds where each participant must answer the others by
name, explicit `CONSENSUS: YES/NO` votes, and a moderator report that records dissent — produces a
more balanced, better-tested answer.

The extension does this with your logged-in chat tabs; the web app with your API keys. Agent Mode
brings the same method to the AI agent you already work with:

| | Extension | Web app | **Agent Mode** |
|---|---|---|---|
| Who thinks | ChatGPT, DeepSeek, Qwen… in your tabs | Models via your API keys | Your agent and its role-play sub-agents (or several real agents) |
| Keys / accounts | Your chat logins | API keys | None beyond your agent |
| Where you watch | Side panel | The page | Live viewer + "🤖 Agent sessions" in the extension / web app |
| Best for | Mixing real model families | No install | Asking your agent for a deliberated analysis inside your work |

Typical uses: stress-testing a technical decision before you build, a go/no-go with conditions,
red-teaming a plan, a balanced brief on a contested question.

## How it works

```
 you: "Use Consensus Room to debate whether we should …"
   │
   ▼
 your agent ──MCP──▶ consensus-room-mcp (local, no network)
   │  1. designs a panel (roles)          ├─ runs the protocol: rounds, peer redistribution,
   │  2. answers each seat's prompt       │  CONSENSUS votes, round cap, host messages
   │     (one sub-agent per seat)         ├─ saves rooms to ~/.consensus-room/agent-rooms/
   │  3. writes the moderator report      └─ serves the live viewer on 127.0.0.1:4747
   ▼
 report: Final Conclusion · who argued what · agreements · disagreements · risks · next steps
```

The protocol is the same one the extension uses:

1. **Round 1** — every seat answers independently (it cannot see the others).
2. **Round 2+** — every seat receives the *other* seats' previous answers (never its own), must
   respond to them by name, may concede only to genuinely stronger reasoning, and ends with
   `CONSENSUS: YES` or `CONSENSUS: NO`.
3. **Ends** when every seat votes YES, the round cap is reached, or you wrap up / stop.
4. **Report** — the moderator seat writes a structured report; the server adds a header (question,
   statistics, final votes) and saves Markdown + a printable HTML page + the full transcript.

## Who decides the roles

Both ways are supported:

- **The agent designs the panel.** It reads the question, calls `consensus_suggest_panel` for ideas
  and the persona library (Strategist, Skeptic, Risk Manager, Contrarian, Synthesizer, Domain Expert,
  Customer Advocate, Engineer, CFO / Economist, Ethicist, Regulator / Legal, Operator, Futurist,
  Historian, …), then writes roles tailored to your question.
- **You decide the panel.** Tell the agent the seats and what each should argue, e.g.
  *"Debate it with a hospital CFO who cares about cost, a patient advocate, a regulator, and a
  skeptic."* The agent passes your roles to `consensus_start` as written.

Each seat's answers come from the agent: ideally **one fresh sub-agent per seat** that sees only
that seat's prompt, so perspectives stay independent. Agents without sub-agents answer each seat in
turn, strictly in role.

## Set it up (step by step)

Agent Mode works with **any agent that supports MCP**. It has two parts, kept in
[`agent-mode/`](agent-mode/README.md):

- **The MCP server** (`agent-mode/mcp-server/`), standard MCP over stdio. It gives the agent the
  `consensus_*` tools.
- **The skill** (`agent-mode/skill/consensus-room/SKILL.md`), the playbook. It uses the open
  [Agent Skills](https://agentskills.io) format, read by Claude Code, Codex CLI, Cursor,
  GitHub Copilot / VS Code and others. For agents without skill support, the same text is in
  [`agent-mode/instructions/consensus-room.md`](agent-mode/instructions/consensus-room.md) to paste
  into `AGENTS.md`, `GEMINI.md`, `.cursor/rules` or `.github/copilot-instructions.md`.

**Requirements:** Node.js 18 or newer.

**1. Get the code and install the server's dependencies**

```bash
git clone https://github.com/cusp42/consensus-room-agent.git
cd consensus-room-agent/agent-mode/mcp-server
npm install
npm test          # optional: 20 tests, ~5 seconds
cd ../..
```

**2. Run the installer** (from the repository root). It finds the agents on your computer and,
for each one, registers the server and installs the skill (or the instructions block):

```bash
node agent-mode/install.mjs                       # dry run: shows exactly what it will change
node agent-mode/install.mjs --apply               # do it for every agent found
node agent-mode/install.mjs --apply --agents=codex,cursor     # only some agents
node agent-mode/install.mjs --apply --uninstall   # remove everything it added
```

It merges into existing config files (never replaces them), writes a backup next to each file it
edits (`*.bak-<timestamp>`), and can be re-run safely.

| Agent | MCP server registration | Playbook |
|---|---|---|
| Claude Code | `claude mcp add --scope user consensus-room -- node <server.js>` | skill → `~/.claude/skills/consensus-room/` |
| Codex CLI | `[mcp_servers.consensus-room]` in `~/.codex/config.toml` | skill → `~/.agents/skills/consensus-room/` |
| GitHub Copilot / VS Code | `"servers"` entry in VS Code's user `mcp.json` | skill → `~/.agents/skills/consensus-room/` (shared) |
| Cursor | `"mcpServers"` entry in `~/.cursor/mcp.json` | skill → `~/.cursor/skills/consensus-room/` |
| Gemini CLI | `"mcpServers"` entry in `~/.gemini/settings.json` | instructions block in `~/.gemini/GEMINI.md` |
| Anything else | stdio server: command `node`, argument `<repo>/agent-mode/mcp-server/src/server.js` | paste `agent-mode/instructions/consensus-room.md` into its instructions |

**Codex note:** Codex asks you to approve each MCP tool call by default. Approve the Consensus Room
calls when asked, or install with `--trust-codex` to pre-approve this server's tools
(`default_tools_approval_mode = "approve"`).

**3. Restart the agent** (or start a new session) and check that the `consensus_*` tools are
listed. Your client may show them with a prefix such as `mcp__consensus-room__consensus_start` or
`consensus-room/consensus_start`; they are the same tools.

<details><summary>Manual setup, without the installer</summary>

Claude Code:
```bash
claude mcp add --scope user consensus-room -- node /absolute/path/to/consensus-room-agent/agent-mode/mcp-server/src/server.js
cp -r consensus-room-agent/agent-mode/skill/consensus-room ~/.claude/skills/
```

Codex CLI: `~/.codex/config.toml`
```toml
[mcp_servers.consensus-room]
command = "node"
args = ["/absolute/path/to/consensus-room-agent/agent-mode/mcp-server/src/server.js"]
```
and copy `agent-mode/skill/consensus-room` to `~/.agents/skills/`.

Cursor: `~/.cursor/mcp.json`
```json
{ "mcpServers": { "consensus-room": { "command": "node", "args": ["/absolute/path/to/consensus-room-agent/agent-mode/mcp-server/src/server.js"] } } }
```
and copy the skill folder to `~/.cursor/skills/`.

GitHub Copilot / VS Code: user `mcp.json` (Command Palette → "MCP: Open User Configuration")
```json
{ "servers": { "consensus-room": { "type": "stdio", "command": "node", "args": ["/absolute/path/to/consensus-room-agent/agent-mode/mcp-server/src/server.js"] } } }
```
and copy the skill folder to `~/.agents/skills/` (or `~/.copilot/skills/`).

Gemini CLI: `~/.gemini/settings.json`
```json
{ "mcpServers": { "consensus-room": { "command": "node", "args": ["/absolute/path/to/consensus-room-agent/agent-mode/mcp-server/src/server.js"] } } }
```
and add `agent-mode/instructions/consensus-room.md` to `~/.gemini/GEMINI.md`.

On Windows use the full path with forward slashes, e.g. `C:/Users/you/consensus-room-agent/agent-mode/mcp-server/src/server.js`.
</details>

**No MCP client?** Any agent that can run shell commands (a cloud sandbox, a scheduled routine,
CI) can use the dependency-free runner with the same tools and arguments, with no `npm install`:
`node agent-mode/mcp-server/scripts/room.mjs <tool> '<json>'` (see `--help`).

**Tested with:** Claude Code and Codex CLI (a full debate run by Codex alone, and a mixed room
where Claude Code started the debate and Codex joined an external seat). The other agents use the
same standard MCP server and skill format.

## Run your first debate

Ask in plain words:

> Use Consensus Room to debate whether our team should migrate from REST to GraphQL this quarter.
> Four seats including a skeptic. Max 3 rounds.

The agent will:

1. call `consensus_start` and give you a **viewer link** (`http://127.0.0.1:4747/room/…`; the page
   also opens in your browser),
2. answer round 1 for each seat and submit (`consensus_submit_turns`),
3. repeat for each round until the room reports `awaiting_report`,
4. write the moderator report (`consensus_submit_report`) and give you the Final Conclusion, the
   vote outcome, and the report links.

## Watch, steer and share

Open the viewer link (or **🤖 Agent sessions** in the Consensus Room extension / web app):

- **Round table** — who has answered, who voted YES or NO; the centre turns green on consensus.
- **Transcript** — every round, every seat, with votes.
- **Host controls** — send a message *as facilitator* (steers the next round) or *as participant*
  (joins the debate as another voice), **Wrap up** (next round is final), **End meeting**.
  Your messages reach every seat in the next round; the agent picks them up automatically.
- **Share** — download the transcript or report as Markdown, open the printable report page
  (print → Save as PDF), or copy the report.

Files are kept in `~/.consensus-room/` (`agent-rooms/` and `reports/`), so reports stay available
after the agent session ends. To browse old sessions without an agent: `cd agent-mode/mcp-server && npm run viewer`.

## Debate with several real agents

Different agents can sit at the same table — for example Claude Code in one repo and Codex in
another, each arguing from its own context.

1. The first agent starts the room with seats marked `"runtime": "external"`:
   *"Start a Consensus Room debate on X with a Strategist and a Skeptic, plus an external seat
   'Backend team (Codex)'."*
2. It returns a `room_id`. Give it to the other agent:
   *"Join Consensus Room room cr-… with consensus_join and argue for the backend team."*
3. Each agent answers its own seats; the room waits for everyone each round. If an agent never
   shows up, the host agent can skip its seat.

Rooms live on disk, so this works across separate agent processes on the same computer.

## Tool reference

| Tool | Purpose |
|---|---|
| `consensus_suggest_panel` | Suggested panel + persona library for a question |
| `consensus_start` | Create a room (question, goal, 2-8 seats, max rounds, moderator); returns round-1 prompts and the viewer link |
| `consensus_submit_turns` | Submit seat answers; returns the next round's prompts or the report prompt |
| `consensus_get_turns` | What you owe right now (prompts, report prompt, or final links) |
| `consensus_join` | Take an external seat in another agent's room |
| `consensus_host` | `facilitate`, `discuss`, `wrap_up`, `stop`, `skip_seat`, `resume_seat` |
| `consensus_submit_report` | Publish the report → `.md`, `.html`, transcript |
| `consensus_get_room`, `consensus_list_rooms` | Read a room / list sessions |

Every result includes `next_action`, so the agent always knows its next step. Full details:
[agent-mode/mcp-server/README.md](agent-mode/mcp-server/README.md).

## Troubleshooting

- **The agent doesn't show `consensus_*` tools** — check the absolute path in the registration,
  run `node /path/to/consensus-room-agent/agent-mode/mcp-server/src/server.js` once to see errors (it waits silently on stdin when fine;
  press Ctrl+C), and restart the agent.
- **The viewer link doesn't open** — the viewer uses the first free port from 4747 to 4756; use the
  link the agent printed. It lives as long as an agent session (or `npm run viewer`) is running.
- **"Agent sessions" in the extension says no agent is connected** — the viewer isn't running;
  start a debate from your agent or run `npm run viewer`.
- **All seats sound the same** — ask the agent to use one sub-agent per seat with only that seat's
  prompt, and to give seats sharper, conflicting roles.

## FAQ

**Does it need API keys or an account?** No. Your agent's own model does the thinking; the server
runs locally and makes no network calls.

**Is anything uploaded?** No. Rooms and reports are files on your computer. The viewer listens on
127.0.0.1 only, and host controls accept requests only from the viewer itself and the Consensus
Room extension / web app.

**Can I mix real models (e.g. ChatGPT and DeepSeek) in Agent Mode?** Agent Mode seats are answered
by agents. To debate real model families, use the extension (your chat tabs) or the web app
(your API keys), or seat several different agents as external participants.

**Can I give an agent just the website?** The agent still needs the MCP server installed locally
(steps above) — a website alone cannot give an agent new tools. The page
https://consensus.cusp42.com/agents.html contains these instructions in a form agents can follow.
