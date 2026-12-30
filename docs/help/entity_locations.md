# Entity locations

Confidence: MEDIUM — every claim here carries an in-repo line anchor; upstream sources were not re-verified in this pass.

Each coding agent stores skills, slash commands, subagents, and hooks in different directories. This page is the single source of truth for where `superskill install` writes each entity type per target — verified against each agent's source code (`vendors/`).

## Entity locations — global (user-level, `~`)

| Agent | Skills | Slash Commands | Subagents | Hooks |
| ------- | -------- | --------------- | ----------- | ------- |
| **Claude Code** | `~/.claude/plugins/<name>/skills/` | `~/.claude/plugins/<name>/commands/` | `~/.claude/plugins/<name>/agents/` | `~/.claude/plugins/<name>/hooks/hooks.json` |
| **Codex** | `~/.agents/skills/` | `~/.codex/prompts/` | `~/.codex/agents/` | — |
| **Pi** | `~/.pi/agent/skills/` ¹ | `~/.pi/agent/prompts/` | `~/.pi/agent/agents/` ² | extensions ³ |
| **omp** | `~/.omp/agent/skills/` | `~/.omp/agent/commands/` | `~/.omp/agent/agents/` ² | extensions ³ |
| **OpenCode** | `~/.opencode/skills/` | `~/.config/opencode/commands/` | `~/.config/opencode/agents/` | — |
| **Antigravity IDE** | `~/.gemini/config/skills/` | `~/.gemini/antigravity/global_workflows/` | — | `~/.gemini/config/hooks.json` |
| **Antigravity CLI** | `~/.gemini/antigravity-cli/skills/` | — | — | `.agents/hooks.json` (project) |
| **Hermes** | `~/.hermes/skills/` | config.yaml ⁴ | — ⁵ | `~/.hermes/hooks/<name>/HOOK.yaml` |
| **OpenClaw** | `~/.openclaw/plugin-skills/` | — ⁶ | — ⁷ | webhooks ⁸ |
| **Grok Bot** ⁹ | `<sandRoot>/workflows/<plugin>-<name>/SKILL.md` (bridge: thin pointer) | — | — | — |

⁹ **Grok Bot** is the opt-in, install-only Sand-host target (ADR-036), explicit via
`--targets grok-bot` only. Root resolution order: `SAND_DATA` → `<home>/sand-data` → qualifying
`<home>/agent-data`; host-global only, never project-level. Bridge mode keeps the adapted canonical
copy at `<sandRoot>/.superskill/grok-bot/skills/<id>/` with an origin marker
(`.superskill-origin.json`) in each workflow, plus a receipt at
`<sandRoot>/.superskill/manifests/grok-bot/<plugin>/.superskill-manifest.json`, and a deterministic
slash-registration handoff at `<sandRoot>/.superskill/grok-bot/register/<plugin>.json` (task 0130:
preparation only — host registration is never claimed or performed). `--materialize full`
writes the whole tree under `workflows/<id>/` instead. `superskill doctor --targets grok-bot`
checks the layout read-only and reports the handoff directory with registration next steps. First
use: with the cc recovery skill installed, ask a Bot to read and follow
`<sandRoot>/workflows/cc-grok-bot-register/SKILL.md` with `--plugin <installed-plugin>` (task 0132);
otherwise paste install's validated handoff recovery prompt (bridges' hidden canonical recipes may require the Bot's Shell
tool when Read denies `.superskill`).

## Entity locations — project-level (relative to workspace root)

| Agent | Skills | Slash Commands | Subagents | Hooks |
| ------- | -------- | --------------- | ----------- | ------- |
| **Claude Code** | `.claude/skills/` | `.claude/commands/` | `.claude/agents/` | `.claude/hooks/hooks.json` |
| **Codex** | `.agents/skills/` | `.codex/prompts/` | `.codex/agents/` | — |
| **Pi** | `.pi/skills/` | `.pi/prompts/` | `.pi/agents/` ² | `.pi/extensions/` |
| **omp** | `.omp/skills/` | `.omp/commands/` | `.omp/agents/` ² | `.omp/hooks/` / `.omp/extensions/` |
| **OpenCode** | `.opencode/skills/` | `.opencode/commands/` | `.opencode/agents/` | — |
| **Antigravity IDE** | `.agents/skills/` | `.agents/workflows/` | — | `.agents/hooks.json` |
| **Antigravity CLI** | `.agents/skills/` | — | — | `.agents/hooks.json` |
| **Hermes** | `.hermes/skills/` | config.yaml ⁴ | — ⁵ | `.hermes/hooks/<name>/` |
| **OpenClaw** | `skills/` | — ⁶ | — ⁷ | webhooks ⁸ |

## Notes

¹ Pi also reads `~/.agents/skills/` (Codex interop). omp reads from multiple agent directories (Claude Code, Codex, Gemini, OpenCode, etc.).

² Subagents require an extension to be loaded (not built-in). Pi: `subagent` example extension. omp: `omp agents unpack` command.

³ Pi and omp replaced legacy hooks with an **Extensions** system (TypeScript event handlers at `~/.pi/agent/extensions/` / `~/.omp/agent/extensions/`). Legacy hook dirs: `.omp/hooks/pre|post/*.ts`.

⁴ Hermes slash commands: built-in `CommandDef` entries OR user-defined `quick_commands:` in `~/.hermes/config.yaml`. Skills auto-register as `/<skill-name>` — best path.

⁵ Hermes spawns subagents dynamically via `delegate_task` tool; no persistent subagent directory.

⁶ OpenClaw auto-discovers slash commands from skill directories as `/<skill-name>`. No separate commands directory.

⁷ OpenClaw agents are configured in YAML (`agents.list`), not as files in a directory.

⁸ OpenClaw hooks are inbound HTTP webhooks (`hooks.path`, `hooks.transformsDir`) — not coding-agent event hooks. No hook file installation needed.

## How superskill installs

| Agent | Engine | Notes |
| ------- | -------- | ------- |
| **Claude Code** | `claude plugin marketplace add` + `claude plugin install` | Native plugin system — handles all entity types automatically |
| **Codex** | superskill skill writer + hook merge | `.agents/skills/`; hooks in `.codex/hooks.json` |
| **Pi** | superskill skill writer + native hook modules | Shared `.agents/skills/`; Pi native agents under `~/.pi/agent/agents/` |
| **omp** | native plugin install + native hook modules | Native plugin cache under `~/.omp/plugins/cache/` |
| **OpenCode** | superskill skill writer + native hook modules | `.opencode/skills/` (project) / `.config/opencode/skills/` (global), OpenCode commands, per-plugin hook modules |
| **Antigravity IDE** | superskill skill writer + hook merge | Skills via shared `.agents/skills/` (project) or `~/.gemini/config/skills/` (global); hooks in the `superskill-<plugin>` group of `.agents/hooks.json` / `.gemini/config/hooks.json` |
| **Antigravity CLI** | superskill skill writer + hook merge | Skills via shared `.agents/skills/` (project) or `~/.gemini/antigravity-cli/skills/` (global); hooks in `.agents/hooks.json` project / `.gemini/config/hooks.json` global |
| **Hermes** | superskill copy + canonical hook merge | Copies `opencode` skill output to `~/.hermes/`; merges the canonical `hooks.json` |
| **OpenClaw** | implicit (via `~/.agents/skills/`) | Reads skills from `~/.agents/skills/` (shared root with codex/opencode in global mode). No dedicated dispatch needed. |

Since `@gobing-ai/ts-ai-runner@0.3.21`, `omp`, `hermes`, and `antigravity-cli` are canonical `AgentName` values — slash-command dialect translation maps 1:1. Only `antigravity-ide` still bridges through `opencode`.

## Known gaps

| Gap | Status |
| ----- | -------- |
| **antigravity-cli** commands/subagents | Rulesync doesn't support `antigravity-cli` for commands/subagents (only `antigravity` project-level). |
| **Hermes hooks format** | Superskill writes `hooks.json`; Hermes expects `~/.hermes/hooks/<name>/HOOK.yaml` + `handler.py`. |
| **Hermes commands** | No `commands/` directory. Install commands as skills for slash-command auto-discovery. |
| **omp hooks (`hook emit`)** | `hook emit --target omp` still writes the legacy pi-hooks shim config; `install` uses native omp modules. Pi hooks are native extensions (ADR-039). |
| **OpenClaw agents/hooks** | OpenClaw reads skills from `~/.agents/skills/` (implicitly covered). Dedicated agent YAML config and webhook-based hooks are not managed by superskill. |
