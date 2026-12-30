---
kind: plan
title: Portable MCP configuration and connector verification in Superskill
status: draft
created_at: 2026-12-29
updated_at: 2026-12-29
related: [docs/03_ARCHITECTURE.md, docs/04_DESIGN.md]
tags: [proposal, plugin, config]
---

# Portable MCP configuration and connector verification in Superskill

## 1. Objective and outcome

Let a maintainer declare an MCP server once, plan its installation for multiple clients, preserve unrelated settings and verify the result per target. Support both Claude-style plugin distribution and a standalone server definition through one lifecycle. The first use case is a restricted Spur bot endpoint consumed by local coding agents and managed bots.

This independent feature can ship incrementally. All proposed operations, fields and IDs below are inputs to ideation. Existing capability is described separately. Installation success must answer exactly what changed and how far verification progressed.

| Owner | Authority | Integration |
| --- | --- | --- |
| Superskill | Definition import, target capability matrix, conversion, ownership, safe updates, removal, verification and guided handoff | Returns a redacted per-target receipt |
| [Spur](../../../spur-new/docs/plans/2026-12-29-universal-agent-fleet.md) | MCP endpoint, member identity, tool semantics, authorization and assignment state | Supplies the endpoint contract and a permitted read-only probe from SP-FLEET-003 and SP-FLEET-004 |
| [bot-workspace](../../../bot-workspace/docs/plans/2026-12-29-federated-bot-operations.md) | Choice of endpoints and targets, account provisioning, deployment policy and provider pilots | Consumes receipts in BW-OPS-004 through BW-OPS-006 and verifies actual background work |

Sibling links assume a shared checkout parent. The initial provider pilot may use a guided connector. Superskill does not issue fleet credentials, host the endpoint, select a bot, schedule work or decide whether a provider can perform a business task.

## 2. Premises and dependencies

### Current implementation at 6fa64822

| Source | Existing behavior | Gap to investigate |
| --- | --- | --- |
| [Mapper](../../packages/core/src/mapper.ts#L317) and [install manifest](../../packages/core/src/operations/install-manifest.ts#L19) | MCP is a mapping feature. The mapper reads `mcp.json` or `mcp/mcp.json` and merges the result | Determine server-level provenance, collision and removal semantics across plugins |
| [Rulesync paths](../../packages/core/src/rulesync.ts#L169) and [planning](../../packages/core/src/rulesync.ts#L266) | Target-aware paths include Codex TOML, OpenCode JSON/JSONC and Antigravity variants | Confirm actual transport support, preservation of comments, scope and dry-run behavior per target |
| [Targets](../../packages/core/src/targets.ts#L5) | Coding-agent targets and explicit install-only targets differ. Grok and Grok Bot are distinct | Muse and Rakazo need capability assessment. A supported skills target is insufficient evidence for MCP installation |
| [Grok Bot test](../../apps/cli/tests/commands/install-grok-bot.test.ts#L618) | Bundling emits MCP configuration and translates a plugin-root variable | Emitted bytes cannot establish live registration, sign-in or scheduled access |
| [DSH implementation](../../packages/core/src/operations/dsh-mcp-patch.ts#L2) and [surface](../04_DESIGN.md#L115) | Native MCP loader patch preserves other entries and handles migration | Reuse server ownership patterns where compatible. Avoid flattening target-specific patch behavior |

Inventory installed versions and run existing mapper, rulesync, bundle, update and DSH tests in temporary homes before choosing changes. Preserve the current default target expansion and plugin behavior. No blanket claim that every coding agent supports every transport.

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
| Codex, OpenCode, Antigravity | Existing rulesync path where supported | Read back the intended scope and matching managed server using target-specific format fixtures |
| Claude Code, Pi, omp, Hermes and Grok coding agent | Audit existing native and shared adapter paths individually | Prove each target and transport combination. Sharing a skill directory does not establish shared MCP configuration |
| DSH | Native profile patch | Loader identity and server name match. Other inserts survive update and removal |
| Grok Bot | Bundle or guided HTTPS connector | [Provider setup](https://docs.grok.com/grok-bot/computer-and-apps) permits custom connectors subject to policy. Require independent live evidence to advance beyond bundle or handoff |
| Meta Muse | Guided, account-dependent | [Meta connector permissions](https://www.meta.com/en-gb/help/superintelligence/1687253048996149/) and [third-party demonstration](https://www.arcade.dev/blog/connect-meta-muse-mcp-gateway/) justify a probe. No assumed file access or unattended authorization |
| Rakazo | Guided outbound connector until a supported management interface is verified | Distinguish adding an MCP server to Rakazo from configuring another client to call Rakazo's inbound `/api/mcp`. See sibling `bot-workspace/vendors/rakazo/README.md:181` and `docs/mcp-server.md:5` |

Record client version, transport, scope, authentication, evidence source, installation mechanism and verification depth separately. Enable API mode only with a documented supported registration interface, scoped permission, stable resource identity and read-back evidence. If a platform offers no proven route, emit unsupported with a reason. Do not automate private endpoints or infer success from documentation.

### Proposed command lifecycle

Evaluate extending existing plugin operations first. A possible standalone surface is `superskill mcp` with the verbs below. These are design candidates, not installed CLI instructions. Require equivalent machine-readable results with redaction and stable reason codes.

| Operation | Contract |
| --- | --- |
| list | Show managed servers, ownership, scope, observed state and verification age without credentials |
| validate | Parse and type-check source, transport exclusivity, reference syntax and target compatibility offline |
| plan | Calculate add, update, unchanged, conflict, guided, bundle or unsupported per target. No writes, network probes, process launch or sign-in |
| install | Apply only an authorized current plan. Return native read-back, bundle path, guidance or refusal per target |
| verify | Inspect configured state, then explicitly authorized connectivity, discovery and optional read-only check |
| update | Replan using ownership and current state. Detect stale inputs, manual changes and removals |
| uninstall | Remove only proven owned entries, preserve shared users and give explicit instructions for externally managed disconnects |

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

## 3. Execution sequence

| ID | Priority and dependency | Deliverable and acceptance |
| --- | --- | --- |
| SS-MCP-001 | P0, first | Inventory target/version/transport behavior. Existing plugins retain their target expansion and legacy fixtures |
| SS-MCP-002 | P0, after 001 | Normalize plugin and standalone input. Equivalent sources produce equivalent plans. Reject ambiguous transport and unsafe secret placement |
| SS-MCP-003 | P0, after 002 | Implement safe plan, install, update and removal using existing owners. Reapply without drift and preserve unrelated settings |
| SS-MCP-004 | P0, after 002 | Emit redacted receipts. Distinguish offline, installed, pending consent, discovery and successful probe with a fake server |
| SS-MCP-005 | P1, after 003–004 | Produce a Grok Bot bundle and guided remote configuration. Show bundle-only and verified cases separately |
| SS-MCP-006 | P1, after 004 | Provide explicit guided or unsupported outcomes for Muse and Rakazo. Prove direction and authentication before claiming API support |
| SS-MCP-007 | P1, after 003–004 | Detect drift, revocation and interrupted multi-target updates. Restore only safe writes and explain unresolved targets |

Standalone planning and fixtures can proceed while Spur defines its scoped endpoint. Coordinate live read-only discovery with SP-FLEET-004 and the workspace pilots. Automatic hosted registration remains conditional on evidence.

## 4. Risks and verification

Use temporary project and home directories with synthetic credentials and a local MCP fixture. Compare pre/post bytes outside owned entries. Capture a redacted plan, receipt and rollback diff per target. Test stdio argv boundaries, HTTP discovery, missing environment references, denied consent, timeouts, redirects, unsupported transport, duplicate IDs, shared owners, concurrent edits, malformed TOML, commented JSONC, blank Antigravity config, DSH migration and plugin root rewriting. Verify dry-run leaves absent files absent. Scan all outputs for test secret markers.

Release behind explicit target selection first. Preserve installed plugin behavior and existing ownership formats until upgrade and rollback fixtures pass. Where older manifests lack server ownership, default to read-only inspection. Never silently adopt or delete a server. No live accounts, host settings or plugin publication are required for fixture sign-off.

## 5. Follow-up

- [x] Identify existing conversion paths, ownership boundaries, compatibility cases and conditional provider support.
- [ ] During ideation map each SS-MCP ID to demonstrated reuse or new work. Decide standalone syntax, receipt persistence and CLI shape against existing conventions.
- [ ] Promote accepted interfaces through Superskill's own documentation process. Supply sanitized verification evidence to bot-workspace without assuming runtime authority.
