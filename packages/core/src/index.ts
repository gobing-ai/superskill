/**
 * @gobing-ai/superskill-core — reusable domain logic extracted from the CLI.
 *
 * Public surface: content editing, quality scoring, conversion pipeline,
 * target taxonomy, marketplace resolution, plugin mapping, and the skill
 * writer. Package APIs return structured results and throw typed errors;
 * they do not call `process.exit` or write to stdout/stderr.
 */

// ── Content ──────────────────────────────────────────────────────────────────
export * from './content/backup';
export * from './content/edit';
export * from './content/frontmatter';
export * from './content/hash';
export * from './content/identity';
export * from './content/paths';
// ContentType is defined in content/types and re-exported by quality/types;
// `export *` treats the duplicate as ambiguous, so re-export it explicitly.
export type { ContentType } from './content/types';
export * from './content/types';
export * from './env';
export * from './mapper';
export * from './marketplace';
// ── MCP definitions and target matrix (feature G6) ───────────────────────────
export * from './mcp/definition';
export * from './mcp/install';
export * from './mcp/ownership';
export * from './mcp/probe';
export * from './mcp/receipt';
export * from './mcp/recovery';
export * from './mcp/targets';
export * from './mcp/writers';
// ── Operations ───────────────────────────────────────────────────────────────
export * from './operations/dsh-mcp-patch';
export * from './operations/grok-bot';
export * from './operations/grok-bot-probe';
export * from './operations/install-manifest';
export * from './operations/migrate';
export * from './operations/package';
export * from './operations/post-install';
export * from './operations/runtime-requires';
export * from './operations/scaffold';
export * from './operations/update';
export * from './operations/validate';
// ── Pipeline ─────────────────────────────────────────────────────────────────
export * from './pipeline/adapt-command';
export * from './pipeline/adapt-subagent';
export * from './pipeline/frontmatter-walk';
export * from './pipeline/marketplace-registration';
export * from './pipeline/pi-tools';
export * from './pipeline/rewrite-references';
export * from './pipeline/select-magent';
export * from './pipeline/slash-command';
export * from './pipeline/yaml-utils';
// ── Quality ──────────────────────────────────────────────────────────────────
export * from './quality/agent';
export * from './quality/command';
export * from './quality/context-budget';
export * from './quality/eval-cases';
export * from './quality/evaluate';
export * from './quality/heuristics';
export * from './quality/hook';
export * from './quality/magent';
export * from './quality/replay';
export * from './quality/rubric';
export * from './quality/skill';
export * from './quality/types';
export * from './skill-writer';
// ── Skills ecosystem (ported from vercel-labs/skills, MIT — see vendors/skills/LICENSE) ──
export * from './skills-ecosystem/agents';
export * from './skills-ecosystem/discovery';
export * from './skills-ecosystem/emit';
export * from './skills-ecosystem/fetch';
// `parseFrontmatter` collides with content/frontmatter's export, so the
// skills-ecosystem frontmatter module is re-exported with explicit names.
export {
    type ParsedSkillFrontmatter,
    parseFrontmatter as parseSkillMdFrontmatter,
    parseSkillFrontmatter,
} from './skills-ecosystem/frontmatter';
export * from './skills-ecosystem/github-host';
export {
    assertSafeRootedPath,
    type CanonicalInstallResult,
    cleanAndCreateDir,
    copyDir,
    createSymlink,
    type DurableRollbackResult,
    FilesystemTransaction,
    type FilesystemTransactionJournalOptions,
    getCanonicalSkillsDir,
    installSkillCanonical,
    installTransactionsDir,
    isPathSafe,
    listTransactionJournals,
    type NativeDispatchRecord,
    type NativeDispatchStatus,
    type PendingTransactionRecoveryResult,
    type PlanTransactionPathInput,
    pathsOverlap,
    readTransactionJournal,
    recoverPendingTransactions,
    type SafeRootedPath,
    type TransactionJournalV1,
    type TransactionPhase,
    type TransactionPlannedEntry,
    type TransactionRollbackFailure,
    type TransactionRootKind,
    type TransactionSourceIdentity,
    transactionJournalPath,
    writeBlobSkill,
} from './skills-ecosystem/installer';
export * from './skills-ecosystem/locks';
export * from './skills-ecosystem/operations';
export * from './skills-ecosystem/sanitize';
export * from './skills-ecosystem/source-parser';
export * from './skills-ecosystem/types';
// ── Targets / marketplace / mapper / skill writer ────────────────────────────────
export * from './targets';
