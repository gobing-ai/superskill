# `superskill mcp`

Install MCP servers into several coding agents from one definition file. superskill writes each server in the form the client reads, records which source owns it, and leaves servers you added yourself alone.

## How to use it

### Synopsis

```
superskill mcp validate  <source> [--json]
superskill mcp plan      <source> --targets <list> [--no-global] [--json]
superskill mcp install   <source> --targets <list> [--no-global] [--dry-run] [--plan <file> | --rollback] [--json]
superskill mcp uninstall <source> --targets <list> [--no-global] [--dry-run] [--json]
superskill mcp list      [--no-global] [--json]
superskill mcp verify    <source> --targets <list> [--no-global] [--probe] [options] [--json]
```

`<source>` is an MCP JSON file or a plugin root. In a plugin root, `mcp.json` wins over `mcp/mcp.json`.

| Operation | What it does |
|-----------|--------------|
| `validate` | Check the definitions; writes nothing |
| `plan` | Show the action for each server and target; writes nothing |
| `install` | Apply the plan |
| `uninstall` | Drop this source's ownership; the entry goes when no other source owns it |
| `list` | Show owned servers. A server is `ready` only if every owning target is |
| `verify` | Read the config back, optionally probe the server, and save a receipt |

### Options

| Option | Applies to | Description |
|--------|------------|-------------|
| `--targets <list>` | all but `validate`, `list` | Comma-separated targets (required) |
| `--no-global` | all but `validate` | Use the project config instead of the global one |
| `--dry-run` | `install`, `uninstall` | Show changes without writing |
| `--plan <file>` | `install` | Apply a saved `plan --json`; stops with `stale-revision` if a config changed since |
| `--rollback` | `install` | Undo writes that an interrupted run left pending; cannot be combined with `--plan` |
| `--probe` | `verify` | Connect to the server. HTTPS only, except loopback; stdio servers are not supported |
| `--bearer-env <NAME>` | `verify` | Environment variable that holds the probe's bearer token |
| `--expect-tool <name>`, `--call-tool <name>` | `verify` | Require or call a tool during the probe; repeatable |
| `--observed <state>` | `verify` | Record what you saw in the client: `generated`, `installed`, `authenticated`, `discovered`, `action-verified` |
| `--json` | all | Machine-readable output |

A probe shows that the server answers. It does not show that the client is connected to it.

### Targets

| Target | Global config | Project config (`--no-global`) |
|--------|---------------|--------------------------------|
| `codex` | `$CODEX_HOME/config.toml` (default `~/.codex`) | `.codex/config.toml` |
| `pi` | `~/.pi/agent/mcp.json` | `.pi/mcp.json` |
| `opencode` | `~/.config/opencode/opencode.jsonc` (or `.json`) | `opencode.jsonc` |
| `antigravity-cli`, `antigravity-ide` | `~/.gemini/config/mcp_config.json` | `.agents/mcp_config.json` |
| `claude` | Not written; reported as `guided` | `.mcp.json` |

The full matrix, including `grok`, `dsh`, `grok-bot` and the hosted targets, is in [04 Design](../04_DESIGN.md). `omp` and `hermes` are reported as `unsupported`.

### Plan actions

| Action | Meaning |
|--------|---------|
| `add`, `update`, `unchanged` | The config will change, or already matches. `uninstall` reports a removal as `update` |
| `conflict` | An entry with that name exists and is not owned by this source; it is not overwritten |
| `guided` | You have to add the server in the client yourself |
| `bundle` | Shipped inside a plugin bundle rather than written to a config file |
| `unsupported` | The target cannot express this definition, such as an environment variable renamed for Codex |

### Exit codes

| Code | Meaning |
|------|---------|
| 0 | Success |
| 1 | Bad arguments, source, or saved state |
| 2 | A server was rejected, conflicted, or failed verification |

### Examples

```bash
superskill mcp validate ./mcp.json
superskill mcp plan ./mcp.json --targets codex,opencode
superskill mcp install ./mcp.json --targets codex,opencode
superskill mcp verify ./mcp.json --targets codex --probe
superskill mcp list
superskill mcp uninstall ./mcp.json --targets codex,opencode
```

`superskill install <plugin>` also installs the plugin's MCP servers, under the same ownership, so `mcp uninstall <plugin root>` can remove them. It also exits 2 on a conflict, after installing everything else.

## How it's implemented

`install` plans every target first, then edits only the owned entry in each file, so comments and other settings stay. Ownership lives under `<scope root>/.superskill/mcp/`; `verify` receipts are in `receipts/<target>/<server>.json` there and count for 24 hours.

### Key source files

| File | Role |
|------|------|
| `apps/cli/src/commands/mcp.ts` | Command registration and output |
| `packages/core/src/mcp/targets.ts` | Per-target config locations and server format |
| `packages/core/src/mcp/writers.ts` | JSON and TOML edits that preserve the rest of the file |
