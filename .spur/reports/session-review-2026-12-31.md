# Session review · 2026-12-31

## Outcome

The local gate passed. All 27 installed manifests matched their plugin, target and package version. The two custom MCP entries remain externally managed.

## Time breakdown

Measured with `spur history timeline --group "1,2,3,4" --json` at the verification checkpoint. Elapsed 10:13:31. The CLI rounds durations independently.

| Stage | Time | Wait | Tool calls | Token | Assessment |
| --- | ---: | ---: | ---: | ---: | --- |
| Guard | 2:10 | 3:45 | 19 | 857k / 57k | Reproduced and fixed missing links |
| Upgrade diagnosis | 0:42 | 2:41 | 7 | 450k / 9k | Isolated exit 2 |
| Installation | 2:30 | 9:59:45 | 24 | 1.8M / 28k | Upgraded all plugins |
| Review | 1:58 | 0:00 | 15 | 1.4M / 105k | Added regression checks and ran gate |
| Total | 7:21 | 10:06:11 | 65 | 4.5M / 198k | Wait includes time between prompts |

## Resolved issues

| Issue | Root cause | Resolution | Evidence |
| --- | --- | --- | --- |
| Citation false blocks and false allows | Missing line anchors, case-sensitive host exclusion and partial fragment matches | Recognize bounded file anchors and reject mixed-case hosts | apps/cli/tests/commands/hook-run.test.ts:575, compiled Stop replay, bun run spur-check exit 0 |
| KK missed upgrades | SP conflict stopped the loop | Complete all installs and preserve errors | Real upgrade reached KK, seven isolated shell cases passed |
| Wrong manifest passed verification | Only version compared | Verify plugin and target | ~/tools/dot_files/zshrc2/functions.zsh:536 and upgrade_all.test.zsh |
| Duplicate plugin and development link | Two install channels and symlinked Spur | Removed native CC and restored registry package | codex plugin list -m superskill showed no installed plugin, ~/.codex/hooks.json:82, global Spur directory verified |

## Open issues and risks

| Issue or risk | State | Evidence or confirmation needed |
| --- | --- | --- |
| Custom Codex and OpenCode entries | Preserved intentionally | superskill mcp plan reports two unowned entries. Upgrade can return 2. |
| Local review changes | Unreleased | git status --short |

## Process and environment improvements

Both enforceable checks were applied inline. No pending proposals.

## Triage

| Applied fix / created task | Bucket | What + verification |
| --- | --- | --- |
| Guard and portable validator | Inline | Valid range allowed, mixed-case host and decimal line blocked. 3,276 tests passed. |
| Upgrade verification and exit handling | Inline | zsh -f ~/tools/dot_files/zshrc2/upgrade_all.test.zsh exited 0. All 27 live manifests passed read-only verification. |

## Next actions

Include the guard changes in the next authorized release. Reload the shell function in existing terminals.

# PR #8 session review

## Outcome

[PR #8](https://github.com/gobing-ai/superskill/pull/8) merged at 2c9bf3ba. Its tree matches 38daa361. [Main CI](https://github.com/gobing-ai/superskill/actions/runs/53031139632) passed. The follow-up test is committed locally on main at 5b792a99.

## Time breakdown

The first review checkpoint covered 51:35. The final verification checkpoint measured 2:21:27 with `spur history timeline --group "1,2,3-4,5-6,7-8" --json`. The CLI rounds each duration independently. Wait includes idle time between prompts. Recovery time was not separately attributable.

| Stage | Time | Wait | Tool calls | Token | Assessment |
| --- | ---: | ---: | ---: | --- | --- |
| Review | 4:40 | 2:40 | 41 | 2.8M / 94k | Eight regressions reproduced |
| Push and merge | 16:21 | 25:58 | 42 | 4.2M / 32k | Includes GitHub CI watches and checking the concurrent Sand fix |
| First review | 2:25 | 1:18:57 | 20 | 2.5M / 23k | Tag dry runs and regression coverage |
| Local integration | 3:27 | 4:45 | 16 | 2.4M / 12k | Conflict resolution and combined gate |
| Final review | 2:12 | 0:00 | 15 | 2.3M / 12k | Verified local commits, full gate and real static scan |
| Total | 29:05 | 1:52:21 | 134 | 14.3M / 173k | 2:21:27 elapsed |

## Resolved issues

| Issue | Root cause | Resolution | Evidence |
| --- | --- | --- | --- |
| Invalid scans accepted | Output existence implied success and missing issues counted as clean | Validate staged output before cache promotion | apps/cli/src/skillspector-scan.ts:269,520 at 2c9bf3ba. Eight regression cases failed on f5a55b60 and passed after fixes. |
| Marketplace trust and preview writes | Raw locator and unconditional scanner invocation | Require resolved provenance and skip scanning during previews | apps/cli/src/commands/install.ts:963–981 and compiled CLI smoke test passed |
| Incorrect doctor health | Shared target checks, mutable source paths and missing Sand scope | Separate readiness checks and match installed receipts across roots | apps/cli/src/commands/doctor.ts:68 and apps/cli/src/commands/install.ts:981. Merged head passed 3,299 tests. |
| Merge conflict | Both branches inserted a changelog section at the same location | Preserved both entries verbatim in c3723d2d | CHANGELOG.md:7–24. Both parents are present and git ls-files -u is empty. |
| Missing mixed-target regression | The concurrent fix covered only unscanned Bot discovery | Committed the full regression on main in 5b792a99 | apps/cli/tests/commands/install-scan.test.ts:207 matches the checked branch at 95698628. The combined gate passed 3,304 tests. |
| Live scanner verification gap | Local tests used a fixture | Ran the compiled CLI with temporary SkillSpector 2.14.0 on a synthetic plugin | /tmp/pr8-session-final.BhJ12Y/scan.log and retry.log. JSON reported llm_requested=false, 100% coverage and zero findings. SARIF had a run. Reinstall hit cache and doctor returned no rows. |
| Extra core tag pushed | Inherited push.followTags=true | Kept the release tag per Robin and disabled following in this repository | Dry runs offered 0 tags by default and 123 explicitly. The core tag still points to b7a24035. |

## Open issues and risks

| Issue or risk | State | Evidence or confirmation needed |
| --- | --- | --- |
| Scope of live test | Synthetic plugin only | Real scanner failure paths and LLM mode were outside this smoke test. |

## Process and environment improvements

- **branch-only-push** — Enforceable in repository Git config. The default dry run excluded all tags. Unsetting the local override restores inheritance.
- **sand-scan-regression** — Enforceable in apps/cli/tests/commands/install-scan.test.ts:207. Check CLI exit and JSON across Bot-only and mixed targets. Reverse the saved patch to remove this test.

## Triage

| Applied fix / created task | Bucket | What + verification |
| --- | --- | --- |
| Repository push default | Direct | Both local dry runs left the test remote empty. Global setting remains true. |
| Sand end-to-end test | Inline | The filtered test passed eight assertions but missed aggregate coverage. Full bun run spur-check passed 3,300 tests, 44 pre-checks and 4 post-checks. bun run build passed. |
| Review status | Direct | Verified both changelog sections against their parents, corrected the regression status and ran the real scanner. The final gate and build passed. |

## Next actions

None. The regression is committed. No tasks filed.
