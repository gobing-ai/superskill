---
kind: design
title: Portable MCP configuration and verified connector lifecycle
status: implemented
created_at: 2026-12-29
updated_at: 2026-12-29
related: [G6, docs/00_ADR.md]
tags: [system, G6, plugin]
---

Confidence: MEDIUM — in-repo claims carry line anchors; the Muse and Grok Bot provider pages and the sibling bot-workspace Rakazo docs were checked 2026-12-29 for the hosted classification (task 0188); other upstream routes were not re-verified.

# Portable MCP configuration and verified connector lifecycle

## 1. Issue and scope

Implemented design for [feature G6](../features/G6_portable-mcp-configuration-and-verified-connector-lifecycle.md) under ADR-047 (tasks 0185–0189). Exact CLI signatures and schemas live in [04_DESIGN.md](../04_DESIGN.md).

Maintainers can plan, apply, verify and safely remove a named MCP server across coding clients and managed platforms while preserving existing configuration and distinguishing a bundle from authenticated access.

## 2. Context and constraints

Existing boundaries are visible in packages/core/src/mapper.ts:317, packages/core/src/rulesync.ts:169 and packages/core/src/targets.ts:28. Independent installers could overwrite each other. Shared ownership requires revision checks and explicit conflict recovery for legacy files.

## 3. Solution

Both input forms feed the same normalizer and capability lookup. Writers compare the planned revision, apply only owned changes and read back the target. Guided and bundle modes issue partial receipts. Probe results record their origin and never grant runtime authority.

## 4. Contract and compatibility

### Architecture

```mermaid
flowchart LR
    Plugin[Existing plugin MCP file] --> Import[Import and validate]
    Single[Standalone definition] --> Import
    Import --> Plan[Resolve target capabilities and ownership]
    Existing[Existing target state] --> Plan
    Plan --> Local[Native config writer]
    Plan --> Bundle[Portable bundle]
    Plan --> Guide[Guided connector setup]
    Plan --> API[Verified management API]
    Plan --> Refuse[Unsupported or conflict]
    Local --> Receipt[Redacted target receipt]
    Bundle --> Receipt
    Guide --> Receipt
    API --> Receipt
    Refuse --> Receipt
    Receipt --> Verify[Explicit read-only verification]
```

Reuse the existing TypeScript mapper, target registry, install manifests and conversion pipeline. Keep target quirks in their current adapters. The shared planner produces the same decisions for plugin and standalone inputs. Prefer existing parsers and writers with proven round-trip behavior. An unsupported conversion should identify the lost capability and leave the target untouched.

### Definition and compatibility

Normalize each input into one logical server entry. The table defines proposed semantics, independent of the eventual file syntax. Choose persisted syntax only after testing compatibility with current plugins.

| Field | Meaning and validation |
| --- | --- |
| Server ID and source | Stable server name, owner, source version and scope. Source is an existing plugin or standalone definition |
| Transport | Exactly one of stdio or Streamable HTTP. Preserve existing compatible transports and explicitly classify unmapped cases |
| Stdio | Executable, argument vector, working-directory policy and named environment references. Resolve plugin-root variables only for supported clients |
| Streamable HTTP | Approved endpoint URL, non-secret header names and authentication method. Reject embedded credentials and secrets in URLs |
| Authentication | Target-native OAuth or named environment/secret-provider references. A reference contains no resolved secret |
| Installation | Explicit target, project or user scope, desired mode and managed entry identity. Preserve unrelated target settings |
| Verification | Expected tool names, permitted read-only probe and time budget. Only locally authorized probes may execute |

For example, a workspace profile could request a server named `fleet-reader`, transport Streamable HTTP, an operator-supplied endpoint, native OAuth and expected tool `bot_list`. A second worker profile requires its own authorized credential. Superskill must never convert a tool display filter into an assertion of access control. Spur enforces scope server-side.

Import legacy definitions without rewriting source. Preserve documented plugin-root substitution and existing precedence for the two mapper locations. Flag conflicting definitions during explicit planning. Resolve standalone-relative paths against the declared base. Never execute a command during validation or use a shell to interpolate arbitrary arguments. A client unable to resolve a required secret reference safely receives guided or unsupported status.

### Target decision matrix

| Target | Starting mode | Evidence needed before reporting installed |
| --- | --- | --- |
| Codex, OpenCode, Antigravity | Entry-level writer in the target's own file (task 0186; rulesync no longer writes MCP) | Read back the intended scope and matching managed server using target-specific format fixtures |
| Claude Code, Pi, omp, Hermes and Grok coding agent | Audited in `MCP_TARGET_MATRIX` (tasks 0185–0186): Pi (`~/.pi/agent/mcp.json`, `.pi/mcp.json`), Claude (client-managed `.claude.json` via `claude mcp` / `.mcp.json`), Grok (`~/.grok/config.toml`, `.grok/config.toml`); `omp` and `hermes` report `unsupported: no-verified-adapter` | Sharing a skill directory does not establish shared MCP configuration; Claude, omp and Grok plugin sources return `guided: host-plugin-owned` |
| DSH | Native profile patch | Loader identity and server name match. Other inserts survive update and removal |
| Grok Bot | Bundle or guided HTTPS connector | [Provider setup](https://docs.grok.com/grok-bot/computer-and-apps) permits custom connectors subject to policy. Require independent live evidence to advance beyond bundle or handoff |
| Meta Muse | Guided, account-dependent | [Meta connector permissions](https://www.meta.com/en-gb/help/superintelligence/1687253048996149/) and [third-party demonstration](https://www.arcade.dev/blog/connect-meta-muse-mcp-gateway/) justify a probe. No assumed file access or unattended authorization |
| Rakazo | Guided outbound connector until a supported management interface is verified | Distinguish adding an MCP server to Rakazo from configuring another client to call Rakazo's inbound `/api/mcp`. See sibling `bot-workspace/vendors/rakazo/README.md:181` and `docs/mcp-server.md:5` |

Muse and Rakazo are planning-only hosted platforms (`mcp plan --targets muse,rakazo`): `muse` is `guided: account-dependent` for HTTPS (connectors added in Settings or by asking Muse; no registration API documented), `rakazo` is `guided` through Integrations (stdio requires `MCP_STDIO_ENABLED=true` and `MCP_STDIO_ALLOWED_COMMANDS`), and Rakazo's inbound `https://app.rakazo.com/api/mcp` is `unsupported: inbound-endpoint`. A Grok Bot bundle reports `generated` only; sign-in and discovery come from `mcp verify --observed`. Evidence checked 2026-12-29 (task 0188).

Record client version, transport, scope, authentication, evidence source, installation mechanism and verification depth separately. Enable API mode only with a documented supported registration interface, scoped permission, stable resource identity and read-back evidence. If a platform offers no proven route, emit unsupported with a reason. Do not automate private endpoints or infer success from documentation.

### Command lifecycle (implemented, G6 tasks 0185–0189)

Standalone surface `superskill mcp` shares the core planner and writer with plugin installs. `update` has no separate verb (re-running `install` replans and updates). Exact flags and reason codes: [04_DESIGN.md](../04_DESIGN.md).

| Operation | Contract |
| --- | --- |
| list | Show managed servers, ownership, scope, observed state and verification age without credentials (implemented, tasks 0186–0187) |
| validate | Parse and type-check source, transport exclusivity, reference syntax and target compatibility offline (implemented, task 0185) |
| plan | Calculate add, update, unchanged, conflict, guided, bundle or unsupported per target. No writes, network probes, process launch or sign-in (implemented, task 0185) |
| install | Apply only an authorized current plan (`--plan`, `--rollback`). Return native read-back, bundle path, guidance or refusal per target (implemented, tasks 0186, 0189) |
| verify | Inspect configured state, then explicitly authorized connectivity, discovery and optional read-only check (`--probe`, `--observed`) with redacted `McpReceiptV1` (implemented, task 0187) |
| update | No separate verb: re-running `install` replans from ownership and current state (detects stale inputs, manual changes and removals) |
| uninstall | Remove only proven owned entries, preserve shared users and give explicit instructions for externally managed disconnects (implemented, tasks 0186, 0189) |

### Safe changes and recovery

1. Read the existing source, target and ownership records. Compare normalized entries using stable digests over non-secret desired state. Keep a separate revision precondition so a concurrent target edit invalidates the plan.
2. Identify ownership by target, scope, physical resource and server name. A matching pre-existing unowned server remains external. Different payloads with the same name conflict. Track multiple owners of a compatible managed entry before permitting shared removal.
3. Preserve unknown fields, comments and unrelated servers. If a writer cannot preserve a target safely, produce a reviewable plan and stop that target. Reject ambiguous paths and writes outside the selected scope.
4. Apply local changes atomically where supported, preserving file permissions. Validate, re-read and record the resulting ownership only after success. Keep recovery material private and ephemeral. Never copy complete secret-bearing files into manifests or reports.
5. If the target changes after planning, replan. On partial failure restore only unchanged writes owned by this operation. Preserve user edits and report manual recovery where needed. Report separate outcomes for each target. Re-running after interruption must converge or report conflict.
6. On uninstall, remove the last owned unchanged entry only. Leave externally edited content untouched. Deleting local configuration does not revoke remote OAuth consent. Report pending disconnect or revocation to the authorized operator.

### Verification and trust boundary

```mermaid
sequenceDiagram
    participant O as Operator
    participant S as Superskill
    participant C as Target client
    participant H as MCP endpoint
    O->>S: Plan definition and explicit target
    S-->>O: Redacted changes and limitations
    O->>S: Authorize selected installation
    S->>C: Apply supported configuration or hand off guidance
    C-->>S: Read-back evidence when available
    O->>C: Complete native consent if required
    C->>H: Authorized discovery or read-only probe
    H-->>C: Visible tools and scoped response
    S-->>O: Evidence level, gaps and recovery actions
```

A target receipt should report server ID, source owner, target and scope, mode, change, configuration evidence, authentication state, discovery result, probe origin, timestamp and sanitized reason. Preserve separate facts for generated, installed, authenticated, tools discovered and action verified. An external probe proves endpoint reachability from that probe alone. A provider UI observation must be labeled operator-observed. A successful empty `bot_list` can be valid for a restricted identity. A missing expected tool requires investigation.

Never log OAuth codes, raw headers, secret values or tool payloads. Keep consent in the target's approved flow. Reject unapproved endpoint changes before credential use and never forward credentials across origins. Bound connection time and response size. Treat server tool descriptions as untrusted input. Failed or revoked authentication should invalidate current readiness while retaining historical evidence.

## 5. Tradeoffs and open questions

Extend existing mapper and DSH ownership logic. A standalone installer could ship faster but would compete for the same settings. Safe conversion requires versioned target fixtures. Resolve client-specific transport gaps and migration of legacy ownership with fixtures before enabling a live target.

## 6. Integrated acceptance

Run the actual CLI against temporary homes and a loopback MCP fixture. Capture dry-run and read-back diffs, revoke consent, interrupt an update and retry with a concurrent edit. Verify unchanged unrelated bytes, preserved settings, no leaked secret markers and distinct bundle, discovery and action receipts. Record evidence in the owning task before certification.
