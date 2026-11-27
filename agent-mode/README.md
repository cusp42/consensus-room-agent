# Agent Mode

Everything an AI agent needs to run Consensus Room debates, kept separate from the Chrome extension
and web app code. Works with any agent that supports MCP: Claude Code, Codex CLI, GitHub Copilot /
VS Code, Cursor, Gemini CLI, and others.

```
agent-mode/
├── install.mjs            one-command installer for every agent on the computer
├── mcp-server/            the MCP server: debate engine, consensus_* tools, live viewer, tests
│                          (+ scripts/room.mjs: the same tools with no dependencies, for sandboxes)
├── skill/
│   └── consensus-room/    the agent skill (SKILL.md, open Agent Skills format) — copy as-is
└── instructions/
    └── consensus-room.md  the same playbook as plain text, for agents without skill support
```

| Part | What it is | How agents use it |
|---|---|---|
| [`mcp-server/`](mcp-server/README.md) | Node package (`consensus-room-mcp`). Runs the debate protocol, stores rooms in `~/.consensus-room/`, serves the live viewer on `127.0.0.1:4747`. | Registered once as a stdio MCP server. Gives the agent the `consensus_*` tools. |
| [`skill/consensus-room/`](skill/consensus-room/SKILL.md) | The playbook: when to use Consensus Room, how to design a panel, keep seats independent, and report. | Installed into the agent's skills folder. |
| [`instructions/consensus-room.md`](instructions/consensus-room.md) | The skill's text without its header. Generated from SKILL.md by the installer, so the two never drift apart. | Pasted into `AGENTS.md`, `GEMINI.md`, `.cursor/rules`, `.github/copilot-instructions.md`, … |

## Install

```bash
cd agent-mode/mcp-server && npm install && cd ../..
node agent-mode/install.mjs            # dry run: shows what it will change for each agent found
node agent-mode/install.mjs --apply    # do it
```

| Agent | Server registered in | Playbook installed to |
|---|---|---|
| Claude Code | `claude mcp add --scope user` | `~/.claude/skills/consensus-room/` |
| Codex CLI | `~/.codex/config.toml` | `~/.agents/skills/consensus-room/` |
| GitHub Copilot / VS Code | VS Code user `mcp.json` | `~/.agents/skills/consensus-room/` |
| Cursor | `~/.cursor/mcp.json` | `~/.cursor/skills/consensus-room/` |
| Gemini CLI | `~/.gemini/settings.json` | block in `~/.gemini/GEMINI.md` |

Options: `--agents=codex,cursor` (only some agents), `--uninstall` (remove what it added),
`--trust-codex` (pre-approve the tools in Codex, which otherwise asks before each call).
Config files are merged and backed up first; re-running is safe.

Then restart the agent and ask: *"Use Consensus Room to debate …"*.

Full guide (why, manual setup per agent, multi-agent debates, troubleshooting):
[../README_AGENT_MCP.md](../README_AGENT_MCP.md).
