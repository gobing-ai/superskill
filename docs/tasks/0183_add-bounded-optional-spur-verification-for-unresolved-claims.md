---
schema_version: 1
name: Add bounded optional Spur verification for unresolved claims
status: todo
template: standard
created_at: 2026-12-19T00:33:54.910Z
updated_at: "2026-12-19T00:43:43.614Z"
feature_id: H25
priority: P2
estimate_hours: 5

dependencies: ["0182"]
---

## 0183. Add bounded optional Spur verification for unresolved claims

### Background

Spur 0.4.70 decision show task-evidence-support reports supports/contradicts/insufficient; docs/design/anti-hallucination-v2.md defines optional explicit routing. Existing hook timeout contract is docs/04_DESIGN.md:528.

**Refine corrections (2026-12-18)**
- Existing compiled script runner is intentionally synchronous argv-less (apps/cli/src/commands/script-run.ts:43-48). Async verification uses the existing staged validator path, preserving compiled local validator.
- Spur 0.4.70 task-evidence-support descriptor is WBS-specific, with 0.8 minimum confidence and insufficient fallback. decision run help exits zero on fallback; actual acceptance requires model/accepted and provenance. Existing decision-service supports maker chains; pin a single safe maker rather than implicit chain.
- Installed agent run and decision run leaf help have no read-only or per-call token limit flags. Skip unproven backend; no downstream support is required for local and read-only status verification. Do not imply strict research is currently safe.

### Requirements

- [ ] R1. Extend the existing staged response validator with an explicit --verify-evidence invocation for a bounded JSON request; resolve optional Spur CLI capabilities at that point only. Use documented existing read-only task/feature check/show and decision contracts with validated identifiers; no downstream edits or generic arbitrary CLI executor.
- [ ] R2. No subprocess/model calls from Stop or ordinary raw-text validation. Explicit standard/strict verification has one shared 30s elapsed budget, max 8KiB redacted evidence per model call, 64KiB combined stdout/stderr cap per child, one semantic call and at most one strict research call; no retries. Skip any provider whose model-token limit or read-only agent contract cannot be established; count unknown token use as unavailable.
- [ ] R3. Parse and bind actual result/invocation provenance, require accepted model-source decision with the catalog confidence floor, never treat zero exit, fallback, malformed/mismatched result or timeout as support. Prevent recursion with child mode off, ensure owned child cleanup, use argv only and private temporary evidence files removed after call.
- [ ] R4. Record a capability-gap report for the installed CLI with exact evidence and safe alternatives; if a missing capability requires a downstream change, ask Robin first. Standalone deterministic mode remains functional and optional backend capability absence is a tested result.

### Acceptance Criteria

- [ ] AC1 — Optional Spur integration preserves Superskill ownership (req: R1, R2, R3, R4)
- [ ] AC2 — Verification escalates only unresolved material claims (req: R1, R2, R3, R4)

### Q&A

<!-- Open questions and their resolutions. Delete if none. -->

#### Q&A entry — 2026-12-19T00:34:28.465Z

**Decision:** optional read-only Spur CLI at explicit verification points only; skip unsupported capability and record downstream gap for Robin before any downstream changes. Depends on 0182 claim evidence.

### Design

0182 supplies typed claims/verified evidence/verdicts plus sanitized counters. Explicit async entry point is the existing portable validate_response.ts main / generated validate_response.mjs, invoked via node "$(superskill script path cc anti-hallucination/validate_response.mjs)" --verify-evidence (stdin JSON request v1: {schemaVersion:1,responseText:string, taskWbs?:string, featureId?:string}; 64KiB raw request cap; cwd scope; identifiers validated against actual Spur formats; no command or arbitrary evidence path supplied). No flag changes ordinary RESPONSE_TEXT/stdin text behavior; compiled script-run remains synchronous/argv-less and local-only, as documented in apps/cli/src/commands/script-run.ts:43-48. Explicit result JSON {schemaVersion:1,mode,verdicts,metrics}, sanitized reasons and claim IDs only, exit 0 if mode permits/supported or shadow/basic semantics allow, exit 1 on policy violation, malformed request exit 1 with stable structured error. Never claim evidence merely because JSON was provided by the caller. Off/basic/shadow do not execute Spur even with --verify-evidence; shadow comparison remains report-only. Standard/strict begin with local proof, and use a single optional read-only Spur task/feature query for a relevant claim, only when exact identifier/criterion is available. 'show/check' structured outputs prove recorded status or gate result, not independent correctness. 
Implement optional adapter in plugin-local spur-verification.ts imported only by the explicit async path; shared local evaluator receives no spawn/network dependency. Discover executable from PATH and verify exact leaf help and supported JSON shape (not parent help or exit zero alone). Pin command shapes: spur --no-logo task show <wbs> --json / task check <wbs> --json, feature show <id> --json / feature check <id> --json; never --fix, status writes or arbitrary commands. When compatible task-evidence-support is available, get descriptor via spur --no-logo decision show task-evidence-support --json, validate WBS parameter, labels supports/contradicts/insufficient and fallback insufficient; model call if bounds proven: spur --no-logo decision run task-evidence-support --param wbs=<validated> --evidence <private bounded artifact> --maker <single compatible maker> --json. Pin one maker (configured chain can internally fail over: Spur decision-service.ts:511); no custom catalog, no generic claims routed to task-specific decision. Treat source=model, reason=accepted, confidence >= descriptor threshold, expected id/value, nonempty invocationId and evidenceDigest with documented normalization as necessary for semantic judgment. It cannot manufacture deterministic proof; record separately. 
Current installed CLI 0.4.70 leaf --help has no explicit per-call token bound or agent read-only enforcement flag; status --probe itself calls makers and is excluded from automatic discovery. Do not infer readiness from registration. Until existing trusted provider settings/capability attestation establish token and read-only guarantees, skip semantic/agent route with structured insufficient reason capability-unavailable. Agent run has no read-only flag; do not spawn unrestricted coding agent merely with a prompt. A real accepted semantic call is contingent, not claimed by fake-executable tests. No current downstream changes necessary for deterministic explicit query; actual strict research support may need downstream read-only execution and token-bound contract, explain this exact gap first if needed. 
Use Node child_process.spawn (argv, shell:false, child env SUPERSKILL_AH_MODE=off; minimal inherited env, strip secrets from data; no arbitrary injected argv), single monotonic deadline shared across probes/calls, explicit max stdout/stderr bytes and terminate owned process tree on timeout/overflow. If safe process cleanup cannot be ensured on host, refuse backend. Redact/minimize before writing evidence (0600 temporary file and cleanup finally), no raw transcript or command echo. Keep mode resolver sole config. 0184 consumes metrics with actual available token status, call/latency counts and capability skip reason. No downstream package imports; use existing portable conversion and staged path.

### Plan

- [ ] R1/R2: Before coding add explicit staged validator E2E cases for raw-text unchanged, off/basic/shadow no child calls, malformed/oversized request, actual fake CLI argv and output cap. Extend plugin validate_response.test.ts; create spur-verification.test.ts using controlled fake executable.
- [ ] R1/R3: Confirm installed leaf help/status without --probe and task/feature descriptor/JSON read-only smoke; document known catalog and missing caps. Implement validated read-only status/check adapter, bind evidence to precise claim, parse decision result only if bounds verified.
- [ ] R2/R3: Implement shared budget, recursion suppression, no retry, child cleanup/output cap, private evidence and redaction; test process timeout/overflow/fallback/low confidence/wrong invocation/unknown maker, no unsafe calls; validate genuine accepted fixture and actual read-only installed Spur smoke separately.
- [ ] R4: Regenerate tracked portable twin, update non-hook enforcement guide with explicit entrypoint and unavailable capability behavior, record gap report for Robin first if implementation requires downstream change. Run focused E2E and repo gates.

### Solution

<!-- Change map — HOW/WHERE. A `file:line` table of every touched site, one sentence each; ≤8-line snippets only for non-obvious logic. NO full-function dumps. (Filled at `wip`/`testing`.) -->

### Testing

<!-- Test results + a numeric coverage claim, or explicit `N/A`. (Filled at `testing`.) -->

### Review

<!-- P1–P4 findings table (Severity / File / Finding / Recommendation). (Filled at `done`.) -->

### References

ADR-045; docs/design/anti-hallucination-v2.md:40; docs/04_DESIGN.md:528. Live checks: spur 0.4.70, decision show task-evidence-support and decision/agent run help.

### History
