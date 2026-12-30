---
name: cross-platform-hooks
description: "Cross-platform hook usage guide: event crosswalk, tool name mapping, write-once-deploy-everywhere workflow, and common pitfalls across Claude Code, Codex, OpenCode, Pi, omp, Antigravity, Hermes, and Grok."
see_also:
  - cc:cc-hooks
  - cc:cc-hooks/references/patterns
  - cc:cc-hooks/references/platform-limits
---

# Cross-Platform Hooks Guide

Write hooks once in the plugin's `hooks/hooks.json` (Claude Code format); `superskill install` writes
each target's own form.

## Quick Start

1. Write `hooks/hooks.json` in the plugin (a root `hooks.json` wins when both exist).
2. Put any logic in `scripts/hooks/<hook-id>.ts` and call it with `superskill hook run <plugin> <hook-id>`.
3. Preview, then install:

```bash
superskill hook emit my-plugin --target codex --dry-run
superskill install my-plugin --targets codex,opencode,pi
```

## Event Crosswalk

What superskill writes for each source event. Claude Code and Grok install the plugin natively and
read `hooks.json` themselves, so every event their host knows is available there.

| Source event | Codex | Antigravity (CLI, IDE) | OpenCode | Pi | omp |
|---|---|---|---|---|---|
| `PreToolUse` | `PreToolUse` | `PreToolUse` | `execute.before` | `tool_call` | `tool_call` |
| `PostToolUse` | `PostToolUse` | `PostToolUse` | `execute.after` | `tool_result` | `tool_result` |
| `SessionStart` | `SessionStart` | `SessionStart` | `session.created` | `session_start` | `session_start` |
| `UserPromptSubmit` | `UserPromptSubmit` | — | `session.inbox.enqueued` | `input` | — |
| `Stop` | `Stop` | `Stop` | `session.execution.succeeded` | `agent_end` | `agent_end` |
| `SessionEnd` | — | — | `location.shutdown` | `session_shutdown` | `session_shutdown` |
| `PreCompact` | `PreCompact` | — | — | `session_before_compact` | `session_before_compact` |

- `—` means the hook is skipped on that target.
- Events not listed (`SubagentStop`, `Notification`, …) are skipped on all five.
- Hermes gets the staged `hooks.json` entries merged into its own file, with no event translation.

## Tool Name Mapping

Write matchers with Claude Code tool names (`Bash`, `Read`, `Write`, `Edit`).

| Target | What happens to the matcher |
|---|---|
| Codex | Written unchanged |
| OpenCode, Pi | The generated module matches it, ignoring case, against the canonical tool name |
| Antigravity | Translated: `Bash` → `run_command`, `Read` → `view_file\|read_file`, `Write` → `write_to_file\|write_file`, `Edit` → `replace_file_content\|edit_file` |

Antigravity has no translation for other tool names: those alternatives are dropped, and a hook with
none left is not written.

## Script Paths and Environment Variables

> ⚠️ **`${CLAUDE_PLUGIN_ROOT}` is not portable.** superskill never rewrites it, `$PLUGIN_ROOT` or
> `$PROJECT_DIR`, and does not copy files from `hooks/` to mapped targets. A
> `${CLAUDE_PLUGIN_ROOT}/<script>` command therefore fails on every mapped target. Use the PATH command
> `superskill hook run <plugin> <hook-id>`: it finds the script itself and needs no registration.

The payload's `cwd` field is the portable way to find the project directory.

## Example: Write Once, Deploy Everywhere

### Source: `hooks/hooks.json`

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Bash",
        "hooks": [{ "type": "command", "command": "superskill hook run my-plugin bash-guard", "timeout": 5 }]
      }
    ],
    "Stop": [
      { "hooks": [{ "type": "command", "command": "superskill hook run my-plugin check-tests", "timeout": 30 }] }
    ]
  }
}
```

### What each target gets

| Target | Project install | Global install |
|---|---|---|
| Codex | Entries merged into `.codex/hooks.json` | `~/.codex/hooks.json` |
| Antigravity | Group `superskill-my-plugin` in `.agents/hooks.json` | `~/.gemini/config/hooks.json` |
| OpenCode | One module per hook in `.opencode/plugins/` | `~/.config/opencode/plugins/` |
| Pi | One module per hook in `.pi/extensions/` | `~/.pi/agent/extensions/` |
| Hermes | Entries merged into `.hermes/hooks.json` | `~/.hermes/hooks.json` |
| Claude Code, omp, Grok | Native plugin install; omp also gets generated `hooks/pre\|post` modules | same |

Reinstalling replaces only this plugin's hooks. Your own hooks and other plugins' hooks stay.

## Common Pitfalls

### 1. Using `type: "prompt"` hooks everywhere

Only `type: "command"` hooks are written to mapped targets; `prompt`, `http` and `agent` hooks are
skipped. For the same effect, call an LLM CLI from a command hook's script.

### 2. Relying on fields that are not carried

Mapped targets get the matcher, command and timeout. `if`, `failClosed` and `loop_limit` are dropped,
so put any such condition inside the script.

### 3. Giving `timeout` in milliseconds

It is in seconds. `5000` means 83 minutes, not 5 seconds.

### 4. Expecting all events on all platforms

Check the crosswalk before relying on `UserPromptSubmit`, `SessionEnd` or `PreCompact`.

### 5. Expecting `Stop` to block everywhere

OpenCode runs the hook but cannot keep the session going. See
[platform-limits.md](platform-limits.md).
