---
name: platform-limits
description: "Platform-specific limitations, feature support matrix, and workarounds for hooks that superskill writes to Claude Code, Codex, OpenCode, Pi, omp, Antigravity, and Hermes."
see_also:
  - cc:cc-hooks
  - cc:cc-hooks/references/cross-platform
  - cc:cc-hooks/references/patterns
---

# Platform Limitations and Feature Support

Confidence: HIGH for what superskill writes (read from its emitters). Hosts may support more natively;
that is not covered here.

## Feature Support Matrix

What a hook can do after `superskill install`:

| Feature | Claude Code | Codex | Antigravity | OpenCode | Pi |
|---------|:-----------:|:-----:|:-----------:|:--------:|:--:|
| `type: "command"` hooks | ✅ | ✅ | ✅ | ✅ | ✅ |
| `type: "prompt"` / `"http"` / `"agent"` hooks | ✅ | ❌ | ❌ | ❌ | ❌ |
| Block a tool call (`deny`) | ✅ | ✅ | ✅ | ✅ | ✅ |
| Ask the user (`ask`) | ✅ | Becomes a deny | ✅ | Becomes a deny | ✅ (deny without a UI) |
| Keep the agent going on `Stop` | ✅ | ✅ | ✅ | ❌ | ✅ |
| Rewrite tool input (`updatedInput`) | ✅ | ❌ | ❌ | ❌ | ❌ |
| `UserPromptSubmit` | ✅ | ✅ | ❌ | ✅ | ✅ |
| `SessionEnd` | ✅ | ❌ | ❌ | ✅ | ✅ |
| `PreCompact` | ✅ | ✅ | ❌ | ❌ | ✅ |
| `SubagentStop`, `Notification` | ✅ | ❌ | ❌ | ❌ | ❌ |

The `deny`, `ask` and `Stop` rows assume the script runs through `superskill hook run`, which turns one
neutral `{"decision","reason"}` answer into what each host understands.

## Platform-Specific Details

### Claude Code

Installs the plugin natively and reads `hooks/hooks.json` itself, so nothing is dropped.

**Documentation:** https://docs.anthropic.com/en/docs/claude-code/hooks

### Codex

- **Written to:** `.codex/hooks.json` (project) or `~/.codex/hooks.json` (global), merged by owner.
- **Events:** `PreToolUse`, `PostToolUse`, `SessionStart`, `UserPromptSubmit`, `Stop`, `PreCompact`.
- Codex rejects `permissionDecision: "allow"` and `"ask"`, so `hook run` answers with exit 2 for a deny
  or an ask, and with nothing for an allow.

### Antigravity (CLI and IDE)

- **Written to:** group `superskill-<plugin>` in `.agents/hooks.json` (project) or
  `~/.gemini/config/hooks.json` (global).
- **Events:** `PreToolUse`, `PostToolUse`, `SessionStart`, `Stop`.
- **Matchers:** only `Bash`, `Read`, `Write` and `Edit` have a translation.
- It honours decision JSON at exit 0, not exit codes; `hook run` handles this.

### OpenCode

- **Written to:** one generated module per hook in `.opencode/plugins/` (project) or
  `~/.config/opencode/plugins/` (global).
- **Events:** all in the [crosswalk](cross-platform.md#event-crosswalk) except `PreCompact`.
- `Stop` runs after the session has finished, so it can report but not block.

### Pi

- **Written to:** one native extension per hook, `superskill-<plugin>-<hook>.ts`, in `.pi/extensions/`
  (project) or `~/.pi/agent/extensions/` (global). No hook package needs installing.
- A deny blocks the tool call and an ask opens a confirmation. In a mode without a UI, an ask blocks.
- A `Stop` block queues its reason as a follow-up message, so Pi takes another turn. The next `Stop`
  payload carries `stop_hook_active: true`; check it to avoid a loop.

### omp

- `superskill install` uses omp's plugin install plus generated `hooks/pre|post` modules. They block a
  tool call on exit 2. omp has no `UserPromptSubmit` mapping and cannot be kept going on `Stop`.
- `superskill hook emit --target omp` still writes the older `.omp/hooks.json` form.

### Hermes

- **Written to:** `.hermes/hooks.json` (project) or `~/.hermes/hooks.json` (global), merged by owner
  with no event or matcher translation. Hermes' own hook format is a `HOOK.yaml` directory, so check
  that your Hermes version reads this file.

### Not install targets

superskill writes no hooks for Gemini CLI, Cursor or OpenClaw.

## The `cc/anti-hallucination` Stop hook

The bundled `cc` plugin's own `Stop` hook is emitted only for Claude Code, Codex and Hermes. Pi gets the
plugin's native settlement extension instead (`plugin.json` `extensions.pi`). OpenCode, omp and Grok
cannot prevent a stop, and Antigravity's payload carries no transcript for it to check, so it is not
written there: a hook that looks active but cannot block would be false security.

## Workarounds

| Need | On mapped targets |
|------|-------------------|
| Prompt-style validation | Call an LLM CLI from the command hook's script |
| Conditions (`if`) | Test the payload inside the script |
| Block on hook failure (`failClosed`) | Not available: hooks fail open. Catch errors in the script and answer `deny` |
| Rewrite tool input | Deny, and give the corrected input in the reason |

## Recommendations

1. Use `type: "command"` with `superskill hook run`. It is the only form that works on every target.
2. Match on `Bash`, `Read`, `Write` and `Edit`, the names every target can match.
3. Test on each target. Events, blocking and confirmation differ.
