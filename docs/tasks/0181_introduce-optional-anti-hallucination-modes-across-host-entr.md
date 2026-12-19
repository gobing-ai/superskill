---
schema_version: 1
name: Introduce optional anti-hallucination modes across host entry points
status: todo
template: standard
created_at: 2026-12-19T00:33:54.904Z
updated_at: "2026-12-19T00:42:47.644Z"
feature_id: H25
priority: P2
estimate_hours: 3

---

## 0181. Introduce optional anti-hallucination modes across host entry points

### Background

ADR-045 and docs/design/anti-hallucination-v2.md specify the opt-in environment contract. Current shared guard is plugins/cc/scripts/anti-hallucination/ah_guard.ts:646; Pi adapter calls it at plugins/cc/scripts/anti-hallucination/pi-stop.ts:33; compiled dispatch at apps/cli/src/commands/hook-run.ts:413.

**Refine corrections (2026-12-18)**
- Initial plan omitted compiled script-run's ccValidateResponse and tracked staged .mjs; both are verified normal entry points (apps/cli/src/commands/script-run.ts:62, package.json:24). Cover both and pass caller-provided env rather than ambient env in compiled runners.
- Off before all input inspection was ambiguous: existing bounded stdin adapters read before the guard (validate_response.ts:48, hook-run.ts:492); off bypasses transcript parsing/source reads and verification while preserving stdin drainage.
- Preserve pure v1 verifyAntiHallucinationProtocol for replay and avoid ambient mode leakage; shadow/standard/strict use basic enforcement until 0182 supplies the local evaluator.

### Requirements

- [ ] R1. Resolve SUPERSKILL_AH_MODE once per invocation via plugin-owned resolver (exact lowercase off/basic/shadow/standard/strict; undefined/empty basic; any other value basic with one stderr diagnostic that does not echo the invalid value).
- [ ] R2. Preserve byte-for-byte existing basic hook and validator outputs and exit semantics, shadow emits the basic verdict, off allows before transcript parsing or source reads. Use the same local mode routing for runStopGuard, direct validator, compiled hook/script, Pi settlement and generated staged validator; standard/strict initially report local v2 unavailable at explicit verification points and retain basic enforcement until 0182.
- [ ] R3. Regenerate the tracked portable validate_response.mjs through bun run build:scripts; document env key/manual host opt-in, no external config or mandatory dependency. Verify hook block/deny profiles, direct and staged validator, compiled script/hook and Pi native settlement.

### Acceptance Criteria

- [ ] AC1 — Mode resolution preserves the default and host parity (req: R1, R2, R3)

### Q&A

<!-- Open questions and their resolutions. Delete if none. -->

#### Q&A entry — 2026-12-19T00:34:27.294Z

**Decision:** environment-only policy; basic remains v1, shadow preserves v1, no new config. See ADR-045. Dependencies: none.

### Design

In plugins/cc/scripts/anti-hallucination/ah_guard.ts introduce AhMode and resolveAhMode(raw: string | undefined): AhMode; emit invalid-mode diagnostic once at invocation boundary using the existing stderr path (logger.error or runner stderr). Keep verifyAntiHallucinationProtocol as the pure v1 baseline for legacy consumers and replay; add one shared local mode-aware evaluation function, evaluateResponse(text, mode, turnTools?) returning existing VerificationResult for basic and initial shadow/standard/strict. runStopGuard accepts an optional mode input (default env at actually invoked process); short-circuit off with buildStopOutput({ok:true,reason:'Anti-hallucination disabled'}, profile) before resolveStopContext. Explicit validateResponseText uses the same mode routing, preserving its empty-input reason and exit 0/1. Compiled ccAntiHallucination and ccValidateResponse already receive env objects; pass the value from those objects, not ambient process.env, so injected env and child tests are correct. Direct main and Pi read the existing plugin lib/env gateway; preserve Pi once-per-input cap, aborted/pending skips, and all stop_hook_active/empty/invalid fail-open paths. Off does not disable host stdin drainage (bounded reader unchanged), but avoids subsequent transcript parsing/filesystem/verification. No new flags for ordinary validation, no change to hook mapping, no fresh host adapters. 0182 owns v2 behavior and 0183 owns explicit asynchronous integration; local mode semantics remain shared. Files: ah_guard.ts, validate_response.ts, pi-stop.ts only if needed, apps/cli/src/commands/{hook-run,script-run}.ts, package.json existing build:scripts output and docs/04_DESIGN.md/skill reference. Staged Node bundle must remain Bun-free.

### Plan

- [ ] R1/R2: Before implementation capture allow/block/deny, malformed/empty/loop guard, invalid-mode stderr and off early-return (injected transcript reader must not execute) in existing plugins/cc/scripts/anti-hallucination/tests/ah_guard.test.ts, validate_response.test.ts and pi-stop.test.ts; lock basic fixtures including real compound claim negatives.
- [ ] R1/R2: Add mode resolver and shared local mode dispatch in guard; keep v1 pure, pass env overrides from compiled runners; retain existing host exit/JSON and continuation contracts.
- [ ] R2/R3: Extend apps/cli/tests/commands/hook-run.test.ts and script-run.test.ts to exercise actual compiled registry adapters including supplied env differing from ambient, deny allow shape, stdin/RESPONSE_TEXT precedence, and stdout/stderr separation; run portable Node twin with same fixtures after bun run build:scripts.
- [ ] R3: Sync owning design/skill docs with implemented surface and explicit transitional behavior; run focused fixture suite, biome/typecheck, build and repo gates as required. Leave 0182 a pure v1 baseline and named local mode dispatch seam.

### Solution

<!-- Change map — HOW/WHERE. A `file:line` table of every touched site, one sentence each; ≤8-line snippets only for non-obvious logic. NO full-function dumps. (Filled at `wip`/`testing`.) -->

### Testing

<!-- Test results + a numeric coverage claim, or explicit `N/A`. (Filled at `testing`.) -->

### Review

<!-- P1–P4 findings table (Severity / File / Finding / Recommendation). (Filled at `done`.) -->

### References

ADR-045; docs/design/anti-hallucination-v2.md:7; plugins/cc/scripts/anti-hallucination/ah_guard.ts:646; plugins/cc/scripts/anti-hallucination/pi-stop.ts:33; apps/cli/src/commands/hook-run.ts:413.

### History
