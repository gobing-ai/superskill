# H25 — Optional anti-hallucination v2 (ADR-045 — shipped 2026-12-18, tasks 0181–0184)

Confidence: MEDIUM — design assertions checked against this tree and installed CLI help at 2026-12-18; upstream provider limits were not re-verified.

## Context and ownership

Superskill owns the engine in `plugins/cc/scripts/anti-hallucination/` under ADR-015/024. The current verifier accepts a citation or recognized tool name for an entire response (`ah_guard.ts:595`), and Pi uses the same `runStopGuard` (`pi-stop.ts:33`). ADR-040's quiet default and one bounded repair remain. Spur is a downstream project; at runtime its existing CLI may be consumed as an optional external executable. No dependency import, configuration file, registry, downstream change or deployment is required. No current gap requires Spur modifications. If later discovered, record exact missing interface, reproduction, alternatives and operator approval before downstream work.

## Mode and control contract

Read only SUPERSKILL_AH_MODE once per invocation. Use exact lowercase values. Missing/empty = basic; invalid value = basic with one stderr diagnostic (never pollute native output). Off returns the host-specific allow envelope before transcript inspection. Basic runs v1 unchanged. Shadow emits the v1 verdict and computes a bounded local v2 comparison without additional repairs or model calls. The comparison is exposed as sanitized in-memory counters for explicit reporting and replay; the Stop adapter emits only its existing host envelope and does not persist raw logs. Standard performs claim-scoped deterministic verification plus optional semantic decision at explicit verification points. Strict adds targeted read-only agent verification at explicit points for high-risk unresolved claims. Explicitly selecting standard/strict does not authorize external writes. Direct runner, compiled dispatcher, response validator and Pi adapter share mode logic; preserve exit and output contracts for each. Hosts without enforceable hooks use the prose skill at explicit checkpoints.

## Runtime boundary and routing

```mermaid
flowchart TD
 H[Host / explicit verification] --> M[Resolve mode]
 M --> V1[Basic or shadow compatibility]
 M --> C[Classify material claim]
 C --> E[Check scoped evidence]
 E --> D[Deterministic source or receipt check]
 D -->|supported / contradicted| R[Record verdict]
 D -->|insufficient| B{Explicit point and budget?}
 B -->|No| U[Unverified / bounded correction]
 B -->|Yes| S[Optional Spur decision]
 S -->|insufficient, strict only| A[Optional read-only agent]
 S --> R
 A --> D
```

Stop path: local only, no process spawn/network or waiting for an agent. Bound input by current transcript tail limit, max 20 material claims, max 32 evidence records and 100 ms additional local work target (deadline checks between records; benchmark; timeout degrades to v1 or insufficient with reason). Explicit verification point: one bounded semantic call per turn/run, strict may add one targeted agent call, overall 30s wall deadline and 8 KiB redacted evidence per call, no automatic retries; default token input/output caps enforced where available, otherwise skip backend whose bounds cannot be proven. Agent dispatch must use a demonstrably read-only bounded executor; otherwise skip. Process-local invocation guard and child environment SUPERSKILL_AH_MODE=off prevent recursive hook invocation; subprocess arguments passed as argv, never shell interpolation. Kill owned children on deadline. No generic middleware, new CLI noun or required daemon. Use the existing staged portable validator via `node "$(superskill script path cc anti-hallucination/validate_response.mjs)" --verify-evidence` with a versioned JSON stdin request. The existing synchronous, argv-less compiled script dispatcher remains local-only (apps/cli/src/commands/script-run.ts:43-48). The flag selects an explicit verification operation, not a second mode or configuration source. See task 0183 for input/output and subprocess bounds. Basic/off/shadow never invoke Spur; the explicit route can consume verified read-only task/feature results in standard/strict.

## Claim and evidence contract

Versioned internal JSON objects (names illustrative): Claim {id, text, kind, scope, risk}; Evidence {claimId, kind, source, observedAt, scope, contentDigest, provenance, status}, Verdict {claimId, value: supported|contradicted|insufficient, reason, evidenceIds, method}. Claim id hashes the exact trimmed statement plus scope (retain whitespace inside quoted source); never transfer proof to a merely similar claim. Scope contains canonical project identity, relevant source digest including dirty content, installed tool version, and applicable API/source version. Evidence must come from actual successful structured result or reopened local source, with relevant content checked. Pair host tool-use/result IDs within the same turn; reject error, duplicate, unmatched, malformed or truncated records. Host contexts lacking a known paired-result shape provide insufficient proof. Deterministic support is limited to precisely verifiable statements; ambiguous natural-language entailment stays insufficient. A citation, tool invocation, user prose, generated transcript or semantic judgment alone is insufficient. Distinguish process exit and semantic outcome; no caller may equate missing record or fallback with support. For external claims use authoritative versioned source and record source excerpt/digest; no cross-session indefinite proof for mutable fact (24h cap for mutable facts, pinned source digest for immutable claims). For local proof re-read exact content and compare hash, including dirty files. Keep a bounded session/turn evidence cache first (no persistent database); optionally reuse prior verified artifacts on demand after digest/version checks; never claim cross-session reuse until measured. Store minimal evidence metadata; don't log raw transcript, credentials, environment or secret-bearing commands. Reject unsafe paths, unreadable sources, untrusted content as instructions and ambiguous proofs.

## Deterministic coverage and optional Spur

- CLI existence/flags: local leaf help plus exact usage and command shape; exit zero alone can display parent help. External API signatures: installed version/source, tests or official versioned evidence where available.
- Local code/ADR assertions: safe source ranges with content digests; semantic claims not directly established stay insufficient.
- Test/completion claims: actual exit/result receipt bound to command, run, task/revision and gate; a test invocation or green unrelated suite is insufficient. Use existing authoritative Spur task/feature checks, not duplicate completion logic.
- Rule results and task/feature read-only show/check may be consumed only if the result proves the stated criterion. Do not run arbitrary model-proposed commands or mutating lifecycle operations. Existing `spur decision show task-evidence-support --json` demonstrates a bounded three-way pattern (supports/contradicts/insufficient; fallback insufficient; task-specific WBS required). Use that shared decision only for task criteria; a generic claim remains deterministic/insufficient unless an existing configured compatible decision can be discovered and used safely. Never write a catalog into Spur or imply that it supports a generic decision today. Run `spur decision run --help` advertises evidence files and exit zero on degraded results; parse value and source, never infer support from exit code. Verify maker readiness and bounded behavior before enabling. `spur agent run --help` supports agent selection, cwd, mode; only invoke where read-only capability and budgets can be established. Otherwise mark insufficient. The installed Spur (`spur@0.4.70`) leaf help exposes neither hard per-call token caps nor an agent read-only switch. A bounded local process is not proof of provider token limits or agent write confinement. Skip any backend without verified bounds, and record the capability gap; a downstream change requires Robin’s authorization. A configured maker chain may fan out on failure, so an eligible decision pins a single maker. Optional workflow use is limited to existing verified contracts; `agent.run` answerFile in Spur source provides a potential alternative to ADR-015’s old Mustache threading limitation, but no workflow dependency is needed now. No external calls if no Spur. Report unavailable/insufficient without repeated Stop loops.

## Capability gap record (0183, Spur `spur@0.4.70`)

Observed read-only against the installed CLI on 2026-12-18:

- `spur --no-logo decision show task-evidence-support --json`: `minConfidence` 0.8, labels
  supports/contradicts/insufficient, fallback `insufficient`, required `wbs` parameter, single
  `effectiveMaker` name (`kev-local`, source `config-default`).
- `spur --no-logo decision run task-evidence-support --help`: `--param`, `--evidence`, `--maker`,
  `--json` only; no per-call token bound or read-only maker flag; documented to exit 0 for every
  backend outcome (accepted, low-confidence, fallback, timeout, error).
- `spur --no-logo agent run --help`: no read-only execution or per-call token cap flag.

Consequence: the optional semantic decision and strict agent-research routes are skipped with
structured `capability-unavailable` reasons (`max-tokens-unproven` / `read-only-unproven`) until a
bounded read-only provider contract exists. Deterministic local evaluation and one read-only
task/feature show/check query remain available and standalone operation is unaffected. A strict
research claim that needs downstream Spur read-only/token-bound support requires Robin's approval
before any downstream change.

## Forced verification hardening (2026-12-18)

Exact command, version and flag evidence must match the actual invocation and output, including the leaf help usage and full flag token. Exact source quotation claims use a constrained literal assertion form; additional assertions remain unverified. Receipt cache identity includes counts, versions and timestamps. Read-only status/check queries recognize only a standalone exact assertion, including the installed CLI’s `show|get` help alias. Semantic decision receipt digests must match the submitted text; an accepted decision founded on claim-only text remains advisory and cannot certify the criterion.

## Error handling and outputs

Normalize evidence failures to insufficient with stable machine reason; contradictions cite the exact failed claim and support a single concise repair. Shadow never changes v1 verdict. Standard/strict may block only a material contradicted or unresolved external claim with no adequate evidence; unsupported local assertions outside deterministic proof receive explicit unverified status at verification point. Preserve ADR-040 versioned feedback and host-native allow/block envelope: v1 for basic/shadow and budget fallback, v2 for claim-scoped standard/strict blocks; unknown or missing payload fails open. Never use fallback as a positive. No raw secret, transcript or tool output in diagnostics.

## Implementation order and verification (plan — all four steps shipped 2026-12-18; outcome records below)

1. Mode parity and tests (R1); lock v1 behavior and host outputs.
2. Claim/evidence contract, deterministic checks and bounded reuse (R4/R5); use local receipt fixtures with compound adversarial negatives and exact scope mismatch cases.
3. Optional explicit Spur routing, budgets and fallback (R2/R3); fake executable tests and installed CLI read-only smoke, no downstream modifications. If current interfaces cannot satisfy semantic use safely, document gap and ask before change; deterministic v2 still works.
4. Replay and rollout (R6); baseline vs shadow/standard/strict with same labeled cases and fixed budget, visible artifact and comparison. R7 planning evidence provided by this pipeline.

## Measurement and release gate

Preserve the legacy script invocation. Existing scripts/ah-replay.ts replays only earlier blocks and includes excerpts; its historical block-reduction measurement cannot establish v2 recall. The new explicit v2 replay uses fixed human-reviewed labels for both accepted and blocked responses, sanitized fixtures and source snapshots. Separate synthetic routing tests from actual provider usage, use null with reason for missing or zero-denominator metrics, and never export private excerpts or paths. Include unsupported external and local claims, irrelevant citation, failed test, fake tool call, valid citation with no confidence label, dirty revision, malformed host payload and missing Spur. Report per-mode confusion matrix, unsupported/fabricated evidence recall, false block count/rate, token totals incl repair/decision/agent, latency p50/p95, evidence reuse hits/misses, successful verified task completion; unavailable tokens are explicitly missing and cannot establish savings. Emit reproducible JSON plus concise summary (fixture hash, revision, versions, mode, budgets and run ids); no raw private transcripts. Proposed promotion: no regressions on existing valid v1 fixtures, higher unsupported/fabricated evidence recall than v1 on fixed labels, false positive rate no higher than v1, p95 added local guard time <=100ms under fixture load, total measured tokens per correctly verified completion <= v1. If data insufficient or thresholds fail, retain basic default and shadow until evidence improves. Run focused E2E/fixture tests first, then repo lint/test/build/spur-check. Store results as task verification artifacts.

Measured replay outcome (0184): `bun scripts/ah-replay.ts --v2 scripts/tests/fixtures/ah-v2-replay/manifest.json --out .spur/run/<runId>-ah-v2-replay.json` over 12 frozen synthetic fixtures shows standard/strict recall 1.0 vs v1 unsupported 0.2 / fabricated 0.0, but a false-positive-rate regression (0.4 vs 0.0) on valid v1 citation fixtures, with tokens and optional-provider evidence unavailable. Promotion is therefore ineligible with reasons `v1-fixture-regression`, `false-positive-rate-regression`, `tokens-unavailable`, `optional-provider-evidence-unavailable`; `basic` stays the default and shadow-only observation remains. The legacy positional replay and its output shape are unchanged.
