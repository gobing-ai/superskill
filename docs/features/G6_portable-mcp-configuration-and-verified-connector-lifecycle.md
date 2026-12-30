---
schema_version: 1
id: "G6"
name: "Portable MCP configuration and verified connector lifecycle"
status: done
priority: P2
tags: []
created_at: "2026-12-29T20:11:15.643Z"
updated_at: "2026-12-30T18:32:37.244Z"
---

# G6: Portable MCP configuration and verified connector lifecycle

## Goal

Maintainers can plan, apply, verify and safely remove a named MCP server across coding clients and managed platforms while preserving existing configuration and distinguishing a bundle from authenticated access.

## Scope

**In scope**

- Run configuration fixtures independently. Use Spur G95 for live scoped discovery and supply target evidence to bot-workspace C3.

- Reuse the plugin mapper, DSH writer and Grok bundle. Use isolated homes and redacted credentials. SP-FLEET-003 and SP-FLEET-004 supply authorized probe semantics. Send verification receipts to BW-OPS-004 through BW-OPS-006 without blocking their guided pilots.
- Design and evidence in `docs/plans/2026-12-29-mcp-configuration-portability.md`.
- SS-MCP-001 (P0, first) — Inventory target/version/transport behavior. Existing plugins retain their target expansion and legacy fixtures. See R1.
- SS-MCP-002 (P0, after 001) — Normalize plugin and standalone input. Equivalent sources produce equivalent plans. Reject ambiguous transport and unsafe secret placement. See R2, R3.
- SS-MCP-003 (P0, after 002) — Implement safe plan, install, update and removal using existing owners. Reapply without drift and preserve unrelated settings. See R4, R5.
- SS-MCP-004 (P0, after 002) — Emit redacted receipts. Distinguish offline, installed, pending consent, discovery and successful probe with a fake server. See R6, R7.
- SS-MCP-005 (P1, after 003–004) — Produce a Grok Bot bundle and guided remote configuration. Show bundle-only and verified cases separately. See R8.
- SS-MCP-006 (P1, after 004) — Provide explicit guided or unsupported outcomes for Muse and Rakazo. Prove direction and authentication before claiming API support. See R9.
- SS-MCP-007 (P1, after 003–004) — Detect drift, revocation and interrupted multi-target updates. Restore only safe writes and explain unresolved targets. See R10.

**Out of scope**

- Running assignments, fleet authorization, account provisioning, private endpoint automation and unapproved host configuration changes.

## Acceptance Criteria

```gherkin
Feature: Portable MCP configuration and verified connector lifecycle

  @core
  Scenario: R1 — Preserve existing installation targets and scope
    # covers: I1
    Given legacy mapper, rulesync, DSH and Grok Bot fixtures in isolated homes
    When the maintainer inventories client versions, formats, transports and effective scope
    Then the matrix distinguishes Grok from Grok Bot and the previous default target set stays unchanged

  @core
  Scenario: R2 — Normalize standalone and plugin definitions identically
    # covers: I2
    Given equivalent named stdio and HTTP entries in supported plugin locations and standalone input
    When the planner resolves each entry for the same target
    Then equivalent sources produce matching decisions and preserve argument boundaries and documented root substitution

  @core
  Scenario: R3 — Reject unsafe or ambiguous definitions offline
    # covers: I2
    Given a definition mixes transports, embeds a secret or requires unsupported reference expansion
    When validation or dry-run planning is requested
    Then the result identifies the rejected capability without writes, process launch, sign-in, network access or secret disclosure

  @core
  Scenario: R4 — Preserve unrelated client settings through the lifecycle
    # covers: I3
    Given TOML, commented JSONC, blank Antigravity and DSH patch fixtures containing unrelated settings
    When an owned entry is installed, reapplied, updated and removed
    Then the second apply is empty and comments, other servers, scope and permissions survive

  @core
  Scenario: R5 — Respect shared and external ownership
    # covers: I3
    Given two plugins share a compatible managed entry and another server belongs to the user
    When the first plugin is removed and a conflicting takeover is requested
    Then the shared server remains for the second owner and the unowned entry is unchanged

  @core
  Scenario: R6 — Distinguish installation from verified connectivity
    # covers: I4
    Given a local fixture alternates between pending consent, discovery and permitted empty bot_list results
    When the operator runs authorized verification and then revokes access
    Then each receipt identifies probe origin, timestamp and highest proven stage, current readiness expires and no synthetic secrets appear

  @core
  Scenario: R7 — Limit remote verification to trusted actions
    # covers: I4
    Given an endpoint redirects to another origin or returns an unexpected tool description
    When a bounded read-only probe starts
    Then no credentials reach the other origin, no suggested tool executes and the failure remains visible

  @core
  Scenario: R8 — Report a Grok Bot bundle as generated until proven live
    # covers: I5
    Given a plugin declares a server with a root variable
    When the operator generates a Grok Bot bundle and later supplies target-side connection evidence
    Then the bundle uses the documented target variable and the receipt distinguishes generation, sign-in and discovery

  @core
  Scenario: R9 — Classify hosted setup by direction and evidence
    # covers: I6
    Given Muse lacks a proven registration API and Rakazo exposes an inbound server
    When the operator plans an outbound workspace connector for each
    Then the result gives guided or unsupported status with rationale and never mistakes inbound access for outbound installation

  @core
  Scenario: R10 — Recover interrupted updates without losing user edits
    # covers: I7
    Given a multi-target update is interrupted and a user edits one target after planning
    When the operator retries, rolls back or uninstalls
    Then the stale revision conflicts, safe owned writes converge and unresolved targets retain independent recovery instructions
```

## Tasks

<!-- AUTO-GENERATED by spur feature refresh -->
| WBS | Task | Status |
| --- | ---- | ------ |
| 0186 | Apply server ownership through native MCP configuration writers | done |
| 0188 | Distinguish Grok bundles from verified hosted connector setups | done |
| 0189 | Recover partial MCP updates and protect concurrent edits | done |
| 0187 | Verify consent and tool discovery with redacted target receipts | done |
| 0185 | Inventory MCP target capabilities and normalize server definitions | done |
<!-- END AUTO-GENERATED -->

## Notes

## History

- 2026-12-29T21:54:18.845Z moved J → G6 (system)
- 2026-12-30T02:09:27.237Z backlog → active (system)
- 2026-12-30T18:32:36.666Z active → verifying (system)
- 2026-12-30T18:32:37.244Z verifying → done (system)

