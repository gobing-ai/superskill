import { TARGETS, type Target } from '@gobing-ai/superskill-core';
import { echo, echoError } from '@gobing-ai/ts-utils';
import { type Command, InvalidArgumentError } from 'commander';
import { formatValidationResult, type ValidationResult } from '../operations/validate';

/** Parse and validate a quality delta margin in the inclusive [0, 1] range. */
export function parseMargin(value: string): number {
    const margin = Number(value);
    if (!Number.isFinite(margin) || margin < 0 || margin > 1) {
        throw new InvalidArgumentError('margin must be a finite number between 0 and 1');
    }
    return margin;
}

/** Add --target <agent> option (common to all operations). */
export function addTargetOption(cmd: Command): Command {
    return cmd.option('-t, --target <agent>', 'Target agent platform', 'claude');
}

/** Add scaffold-specific options; invocation mode is meaningful only for skills. */
export function addScaffoldOptions(cmd: Command, includeInvocationMode = false): Command {
    const configured = cmd
        .option('-d, --description <text>', 'Content description')
        .option('-t, --target <agent>', 'Target agent platform', 'claude')
        .option('-o, --output <dir>', 'Output directory (default: cwd)')
        .option('--template <tier>', 'Template tier (e.g. minimal / standard / specialist)')
        .option('--tools <list>', 'Comma-separated tool names to pre-populate frontmatter');
    if (includeInvocationMode) {
        configured.option(
            '--invocation-mode <mode>',
            "Skill invocation axis: 'user' (disable-model-invocation + one-line description) " +
                "or 'model' (trigger-rich description, default)",
        );
    }
    return configured.option('--force', 'Overwrite existing file if present');
}

/** Add evolve-specific options (F023: --json/--ingest; F024: --margin; G2/G3: --analyze/--history/--rollback/--confirm). */
export function addEvolveOptions(cmd: Command): Command {
    return cmd
        .option('-t, --target <agent>', 'Target agent platform', 'claude')
        .option('--from <date>', 'Analyze evaluations since date (ISO 8601)')
        .option('--propose-only', 'Generate proposal without applying')
        .option('--accept <id>', 'Accept a specific proposal by ID')
        .option('--reject <id>', 'Reject a specific proposal')
        .option('--json', 'Output machine-readable JSON (envelope-out with --propose-only)')
        .option('--ingest <file>', 'Agent-authored proposal JSON (ingest-in mode)')
        .option('--margin <n>', 'Δ-margin gate threshold for accept (default 0.05)', parseMargin, 0.05)
        .option('--eval-gate', 'Enable empirical behavior gate (requires skills/<name>/eval/cases.yaml)')
        .option(
            '--prune',
            'Ablation mode: accept a strictly smaller candidate whose eval-case behavior is not worse (requires --eval-gate)',
        )
        .option('--analyze', 'Print analysis summary (trends, score, data sources) without writing a proposal')
        .option('--history', 'List applied proposal versions from the store')
        .option('--rollback <id>', 'Rollback to a prior version by proposal_id (requires --confirm)')
        .option('--confirm', 'Confirm a destructive operation (required for --rollback)');
}
/**
 * Add hook-evolve-specific options (task 0056 decision C: analyze-only, no apply).
 * Hooks evolve by hand-edit + re-validate; --analyze surfaces the safety/coverage
 * trend from evaluation history without file mutation. Apply/history/rollback
 * paths are NOT exposed for hooks.
 */
export function addHookEvolveOptions(cmd: Command): Command {
    return cmd
        .option('-t, --target <agent>', 'Target agent platform', 'claude')
        .option('--from <date>', 'Analyze evaluations since date (ISO 8601)')
        .option('--analyze', 'Print analysis summary (trends, score, data sources) — analyze-only, no apply')
        .option('--json', 'Output machine-readable JSON');
}
/**
 * Add hook-refine-specific options (task 0061 decision C: suggest-only, no auto-apply).
 * Hooks are fixed by hand-editing hooks.json + re-validating; refine surfaces quality
 * findings as suggestions (what to change and why) without file mutation. The --auto and
 * --save mutation paths are NOT exposed for hooks.
 */
export function addHookRefineOptions(cmd: Command): Command {
    return cmd
        .option('-t, --target <agent>', 'Target agent platform', 'claude')
        .option('--dry-run', 'Preview classified findings and recommendations without writing');
}

/** Add --json option. */
export function addJsonOption(cmd: Command): Command {
    return cmd.option('--json', 'Output machine-readable JSON');
}

/** Add --save option. */
export function addSaveOption(cmd: Command): Command {
    return cmd.option('--save', 'Persist result to data store');
}

/** Add evaluate-specific options (--rubric, --ingest) for the scorer seam (F022). */
export function addEvaluateOptions(cmd: Command): Command {
    return cmd
        .option('--rubric <file>', 'Rubric file path (envelope-out mode with --json: emit scoring work order)')
        .option('--ingest <file>', 'Scores JSON path (ingest-in mode with --save: persist agent-scored results)');
}

/** Add --strict option (validate). */
export function addStrictOption(cmd: Command): Command {
    return cmd.option('--strict', 'Enable all optional checks');
}

/** Add --auto option (refine). */
export function addAutoOption(cmd: Command): Command {
    return cmd.option('--auto', 'Apply low-risk fixes automatically');
}

/** Add --dry-run option (refine): preview fixes without writing. */
export function addDryRunOption(cmd: Command): Command {
    return cmd.option('--dry-run', 'Preview classified fixes and projected delta without writing');
}

/** Resolve --target against TARGETS, defaulting to 'claude'. */
export function resolveTarget(opts: { target?: string }): Target {
    const raw = opts.target || 'claude';
    if (!TARGETS.includes(raw as Target)) {
        throw new Error(`Unknown target: ${raw}. Valid targets: ${TARGETS.join(', ')}`);
    }
    return raw as Target;
}

/**
 * Run an async operation and map its outcome to a process exit code.
 * Thrown errors with ENOENT → exit 2, others → exit 1.
 */
export async function runOperation(fn: () => Promise<number | undefined>): Promise<void> {
    try {
        const code = ((await fn()) as number | undefined) ?? 0;
        process.exit(code);
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        const notFound = (err as { code?: string })?.code === 'ENOENT' || /File not found|no such file/i.test(msg);
        echoError(`Error: ${msg}`);
        process.exit(notFound ? 2 : 1);
    }
}

/**
 * Map a validation result to an exit code:
 * - `_file` field → exit 2 (file not found)
 * - `valid === false` → exit 1 (validation errors)
 * - Otherwise → 0
 */
export function exitFor(result: { valid?: boolean; findings?: Array<{ field: string }> }): number {
    if (result.findings?.some((f) => f.field === '_file')) return 2;
    if (result.valid === false) return 1;
    return 0;
}

/**
 * Print a validation result on the stream its exit code implies (0 → stdout, else stderr) and return the code.
 * A valid result with warnings renders findings text but still exits 0, so the exit code — not the text — picks the stream.
 */
export function reportValidation(result: ValidationResult, json?: boolean): number {
    const code = exitFor(result);
    const output = formatValidationResult(result, json);
    if (code === 0) echo(output);
    else echoError(output);
    return code;
}
