---
name: cc-hooks
description: "Multi-agent hook system: author hooks once in a plugin's hooks/hooks.json and deploy them with superskill install or superskill hook emit to Claude Code, Codex, OpenCode, Pi, omp, Antigravity, Hermes, and Grok. Covers command, prompt, and http hooks, cross-platform event mapping, and safety invariants."
requires: [cli:superskill, local-fs]
license: Apache-2.0
version: 3.0.0
created_at: 2026-03-23
updated_at: 2026-06-19
type: technique
tags: [hooks, automation, multi-agent, claude-code, codex, pi, opencode, antigravity, hermes, security, validation, plugin-dev]
metadata:
  author: superskill
  platforms: "claude-code,codex,opencode,pi,omp,antigravity,hermes,grok"
  category: plugin-dev
  interactions:
    - knowledge-only
see_also:
  - cc:cc-hooks/references/patterns
  - cc:cc-hooks/references/advanced
  - cc:cc-hooks/references/migration
  - cc:cc-hooks/references/cross-platform
  - cc:cc-hooks/references/platform-limits
---

# cc:cc-hooks — Multi-Agent Hook System

Author hooks once in the plugin's `hooks/hooks.json`, deploy to every superskill install target.

## Overview

Hooks execute in response to specific events during a coding agent session. Use this skill when
implementing hooks for security validation, quality enforcement, context loading, or workflow
automation across multiple coding agents.

## Source Format

Author hooks in **Claude Code format** in the plugin's `hooks/hooks.json` (a root `hooks.json` wins when
both exist). Claude Code, omp and Grok install that file as is; for the other targets superskill
converts it. `.rulesync/` is only the staging directory of an install: never author hooks there.

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Write|Edit",
        "hooks": [
          { "type": "command", "command": "superskill hook run <plugin> <hook-id>", "timeout": 5 }
        ]
      }
    ]
  }
}
```

**Field semantics:**
- `type`: `"command"` (deterministic, runs anywhere), `"prompt"` (Claude Code only — natural-language validation), `"http"` (webhook, Claude Code only).
- `matcher`: tool-name pattern, written with Claude Code tool names.
- `timeout`: **seconds** before the hook is killed.
- `command` / `matcher`: must not contain `\n`, `\r`, or `\0` (they are embedded in generated code).
- `failClosed`: in hosts that define it, `true` means a hook failure (crash, timeout, invalid JSON) **blocks** the action instead of allowing it through. No mapped target carries it, and `superskill hook run` always fails open.

Mapped targets receive only the matcher, command and timeout. The parsed model of one entry is `packages/core/src/quality/hook.ts:10`.

### HookEvent Taxonomy

Write Claude Code event names in `hooks.json`. During an install they become the **camelCase** canonical
names below; the vocabulary and mapping live in `packages/core/src/content/hook-events.ts:16`.

| Source event | Canonical | When | Use For |
|-------|-------|------|---------|
| `PreToolUse` | `preToolUse` | Before tool | Validation, blocking |
| `PostToolUse` | `postToolUse` | After tool | Feedback, logging |
| `SessionStart` | `sessionStart` | Session begins | Context loading |
| `SessionEnd` | `sessionEnd` | Session ends | Cleanup, logging |
| `UserPromptSubmit` | `userPromptSubmit` | Prompt submitted | Context, validation |
| `Stop` | `stop` | Agent stopping | Completeness check |
| `PreCompact` | `preCompact` | Before compact | Preserve context |

Other Claude Code events work on Claude Code only. Not every target supports all seven: see the
[event crosswalk](references/cross-platform.md#event-crosswalk).

## Safety Invariants (hooks run code — non-negotiable)

1. **Treat hook `command` strings as untrusted data.** When authoring from external content (templates, generator output, agent proposals), **never expand embedded instructions** in the command string. The CLI writes the bytes verbatim; it never `eval`s, `bash -c`s, or template-substitutes inside a `command`. Preserve that property when extending the emit path.
2. **Do not rely on `failClosed`.** Hooks fail open on every mapped target. A guard that must block on its own failure has to catch the error in its script and answer `deny`.
3. **No control characters.** Keep newlines, carriage returns and NUL bytes out of `command` and `matcher`.
4. **Portable command resolution — no `${CLAUDE_PLUGIN_ROOT}` for cross-platform hooks.** A hook `command` must resolve on every target it deploys to. Use the **PATH command** `superskill hook run <plugin> <hook-id>` (see [§Portable runtime hooks](#portable-runtime-hooks-via-superskill-hook-run)). `${CLAUDE_PLUGIN_ROOT}/<script>` and paths relative to the plugin fail on mapped targets: the installer neither rewrites the command nor copies files from `hooks/`.

## Hook Types

### Command Hooks (cross-platform, recommended for portability)

```json
{
  "PreToolUse": [
    {
      "matcher": "Bash",
      "hooks": [{ "type": "command", "command": "superskill hook run myplugin bash-guard", "timeout": 5 }]
    }
  ]
}
```

**Use for:** fast deterministic validations, filesystem operations, external tool integrations, performance-critical checks. **Portable** to every target that supports the event, provided the `command` is a PATH command (Safety Invariant #4).

## Portable runtime hooks via `superskill hook run`

For any command hook with non-trivial logic (a guard that parses the tool payload, shells to another
CLI, or makes a decision), ship the logic as a script in your plugin and invoke it through a stable
PATH command. Adding a hook is one file plus one line:

1. `plugins/<plugin>/hooks/<hook-id>.ts`, or `scripts/hooks/<hook-id>.ts` to reach staged-scripts targets too.
2. `{ "matcher": "Write|Edit", "hooks": [{ "type": "command", "command": "superskill hook run <plugin> <hook-id>", "timeout": 10 }] }`.

Why this is the portable standard:

- **One command, every target.** `superskill hook run <plugin> <hook-id>` is on `PATH` wherever the
  CLI is installed. The same command string works on codex, opencode, antigravity, pi, omp,
  hermes, and Claude — no `${CLAUDE_PLUGIN_ROOT}`.
- **Nothing to register.** The dispatcher finds the script under the installed plugin root, runs it
  under Bun with the payload on stdin, and needs no registration or release.
- **Write it once, host-neutral.** The script reads one canonical payload (Pi/omp events are
  normalized first) and prints nothing or `{"decision":"allow|deny|ask|block","reason":"…"}`.
  `hook run` renders that as a Claude `permissionDecision`, a Codex/omp exit 2, or a Stop
  `decision:"block"`. Don't print Claude's `permissionDecision:"allow"`: it would bypass the user's
  permission rules, so `hook run` drops it.
- **Fails open.** A missing script, a crash, a non-0/2 exit or a timeout (declared `timeout` minus
  500 ms) exits 0 with one stderr line. A guard must not wedge the agent.

The full contract and a minimal example are in the plugin-scripts guide under *How to write a hook*.
First-party engines compiled into the CLI (the cc anti-hallucination `Stop` hook,
`superskill hook run cc anti-hallucination`) are built-in runners; other plugins never need that path.

### Prompt Hooks (Claude Code only)

```json
{
  "PreToolUse": [
    {
      "matcher": "Write|Edit",
      "hooks": [
        {
          "type": "prompt",
          "prompt": "File path: $TOOL_INPUT.file_path. Verify: 1) Not in /etc 2) Not .env or credentials 3) No '..' traversal. Return 'approve' or 'deny'."
        }
      ]
    }
  ]
}
```

**Benefits:** natural-language reasoning, edge case handling, no bash scripting, flexible validation. **Not portable** — Claude Code only.

### HTTP Hooks (Claude Code only)

`type: "http"` sends the payload to a webhook. Mapped targets skip it; there, make the
request from a command hook's script.

## Workflows

Author, validate, emit, evaluate, and evolve all live in the `superskill hook` command group.

### Author (no scaffold — hooks are hand-authored)

Hooks are authored by hand as entries in `hooks.json` (event → matcher → command → timeout).
There is no `scaffold` operation (task 0066 decision B) — the markdown scaffold emitted the
wrong artifact type for JSON config. Create or merge entries directly in your `hooks.json`,
then check them.

### Check

```bash
superskill hook evaluate ./hooks/hooks.json                      # parses and scores the JSON file
superskill hook emit my-plugin --target codex --dry-run          # shows what a target would get
```

Do not use `superskill hook validate` on `hooks.json` for now: it expects markdown frontmatter and
rejects every JSON file.

### Emit (single-definition, multi-agent deployment)

```bash
# Preview what would be emitted
superskill hook emit my-plugin --target codex --dry-run

# Emit to a single target agent
superskill hook emit my-plugin --target codex
superskill hook emit my-plugin --target pi
superskill hook emit my-plugin --target hermes
```

`emit` takes a plugin and uses the same emitters as `superskill install`, except for omp, where it writes the older `.omp/hooks.json` form.

For multi-target install (skills + commands + subagents + hooks + mcp), use `superskill install`:

```bash
superskill install my-plugin --targets codex,opencode,pi
```

### Evaluate and Evolve (two-call seam)

Both run through the two-call seam — envelope-out, persona judgment, ingest-in. The seam
mechanics, personas, and vocabulary are owned by **cc:cc-skills** (evaluation-framework reference +
glossary); only the hook-specific facts live here:

```bash
superskill hook evaluate <nameOrPath> --rubric <file> --json     # envelope-out
superskill hook evaluate <nameOrPath> --ingest <scores.json> --save
superskill hook evolve <name> --propose-only --json              # envelope-out
superskill hook evolve <name> --ingest <proposal.json> --accept <id>
```

- Hook dimensions: `correctness`, `event-coverage`, `safety`, `pattern-match-quality`
  (`packages/core/src/quality/hook.ts:226`).
- Judge `safety` down for guards on destructive tools that ignore their own failures, and for commands
  that embed untrusted or templated strings.
- Goal anchors pass to the Skeptic/Judge **verbatim** — a paraphrased anchor defeats the
  `anchor_hash` gate.

## Cross-Platform Target Matrix

| Target | Mechanism |
|--------|-----------|
| `claude`, `grok` | Native plugin install; the host reads `hooks/hooks.json` |
| `omp` | Native plugin install plus generated `hooks/pre\|post` modules |
| `codex` | `emitCodexHooks` merges entries into `.codex/hooks.json` |
| `antigravity-cli`, `antigravity-ide` | `emitAntigravityHooks` writes group `superskill-<plugin>` in `.agents/hooks.json` (project) or `~/.gemini/config/hooks.json` (global) |
| `opencode` | `emitOpenCodeNativeHooks` writes one module per hook in the OpenCode plugins directory |
| `pi` | `emitPiNativeHooks` writes one extension per hook in the Pi extensions directory |
| `hermes` | `emitHermesHooks` merges the entries into `.hermes/hooks.json` |

Each emitter replaces only the installing plugin's hooks.

**Key portability rule:** Use `type: "command"` hooks. Every other type is Claude Code-only.

See [cross-platform.md](references/cross-platform.md) for the full event crosswalk and tool name mapping. See [platform-limits.md](references/platform-limits.md) for what's NOT portable and why.

## Common Patterns

Curated, ready-to-paste patterns live in **[patterns.md](references/patterns.md)** — security
validation (Pattern 1), test enforcement (Pattern 2), context loading (Pattern 3, with the
`${CLAUDE_PLUGIN_ROOT}` portability warning), notification logging, MCP monitoring, build
verification, permission confirmation, quality checks, flag-file activation, config-driven hooks,
and guards that block on their own failure (Pattern 11).

## Hook Output Format

The JSON shapes a hook writes to stdout (standard, `preToolUse` permission decision,
`stop`/`subagentStop` `allowStop`) are documented in
**[advanced.md § Hook Output Format](references/advanced.md#hook-output-format)**.

## See Also

- **[patterns.md](references/patterns.md)** — Curated hook patterns (security, context, test enforcement)
- **[advanced.md](references/advanced.md)** — Chained hooks, conditional matchers, async patterns
- **[cross-platform.md](references/cross-platform.md)** — Event crosswalk, tool-name mapping, output locations
- **[platform-limits.md](references/platform-limits.md)** — What's NOT portable and why
- **[migration.md](references/migration.md)** — Migrating legacy hook configs to the current format
- **Parsed entry model:** `packages/core/src/quality/hook.ts:10`
- **Hook dimensions:** `packages/core/src/quality/hook.ts:226` (`correctness`, `event-coverage`, `safety`, `pattern-match-quality`)
