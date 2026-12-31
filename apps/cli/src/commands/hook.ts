import { mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { mapPluginToCanonical, STAGING_DIR_NAME } from '@gobing-ai/superskill-core';
import { echo } from '@gobing-ai/ts-utils';
import type { Command } from 'commander';
import { emitAntigravityHooks, emitCodexHooks } from '../hooks';
import { emitOpenCodeNativeHooks } from '../opencode-hooks';
import { evaluate, formatEvaluationReport } from '../operations/evaluate';
import { evolve } from '../operations/evolve';
import { refine } from '../operations/refine';
import { validate } from '../operations/validate';
import {
    addEvaluateOptions,
    addHookEvolveOptions,
    addHookRefineOptions,
    addJsonOption,
    addSaveOption,
    addStrictOption,
    addTargetOption,
    reportValidation,
    resolveTarget,
    runOperation,
} from './helpers';
import { registerHookRun } from './hook-run';
import { emitHooksForSurrogateTarget, prepareTargetInput, resolvePluginRoot } from './install';

// ── Inner Operation Functions ─────────────────────────────────────────────

async function validateHook(nameOrPath: string, opts: { target?: string; strict?: boolean }) {
    const target = resolveTarget(opts);
    return validate('hook', nameOrPath, { target, strict: opts.strict });
}
async function evaluateHook(
    nameOrPath: string,
    opts: { target?: string; save?: boolean; rubric?: string; ingest?: string },
) {
    const target = resolveTarget(opts);
    return evaluate('hook', nameOrPath, {
        target,
        save: opts.save,
        ...(opts.rubric ? { rubric: opts.rubric } : {}),
        ...(opts.ingest ? { ingest: opts.ingest } : {}),
    });
}

async function refineHook(nameOrPath: string, opts: { target?: string; dryRun?: boolean }) {
    // Task 0061 decision C: hook refine is suggest-only — no auto-apply, no save.
    const target = resolveTarget(opts);
    return refine('hook', nameOrPath, { target, dryRun: opts.dryRun });
}

async function evolveHook(
    name: string,
    opts: {
        target?: string;
        from?: string;
        json?: boolean;
        analyze?: boolean;
    },
) {
    const target = resolveTarget(opts);
    return evolve('hook', name, {
        target,
        from: opts.from,
        json: opts.json,
        analyze: opts.analyze,
    });
}

/**
 * Emit hooks for a single target by resolving a plugin to its canonical
 * `.superskill-stage/hooks.json` and dispatching through the install hook path:
 * native emitters for codex/opencode/antigravity and
 * {@link emitHooksForSurrogateTarget} for pi/omp/hermes.
 *
 * Surrogate-source selection: `omp` reuses the pi staged input, `hermes`
 * reuses the opencode staged input (see ADR-010).
 */
async function emitHook(
    name: string,
    opts: { target?: string; global?: boolean; dryRun?: boolean },
): Promise<{ count: number; message: string }> {
    const target = resolveTarget(opts);
    const global = opts.global !== false;
    const dryRun = opts.dryRun === true;
    const outputRoot = global ? homedir() : process.cwd();

    const pluginRoot = resolvePluginRoot(name).pluginRoot;

    const stageParent = mkdtempSync(join(tmpdir(), 'superskill-hook-'));
    try {
        const outputDir = join(stageParent, STAGING_DIR_NAME);
        mapPluginToCanonical(pluginRoot, name, outputDir);
        if (target === 'claude' || target === 'grok') {
            return { count: 0, message: `No hooks emitted to ${target} (plugin has no mappable hooks).` };
        }
        const source = target === 'hermes' ? 'opencode' : target === 'omp' ? 'pi' : target;
        const canonicalDir = join(prepareTargetInput(outputDir, source, name), STAGING_DIR_NAME);
        const options = { dryRun, global };
        if (target === 'opencode') return emitOpenCodeNativeHooks(canonicalDir, outputRoot, options, name);
        if (target === 'codex') return emitCodexHooks(canonicalDir, outputRoot, options, name);
        if (target === 'antigravity-cli' || target === 'antigravity-ide') {
            return emitAntigravityHooks(canonicalDir, outputRoot, options, name, target);
        }
        return (
            emitHooksForSurrogateTarget(target, canonicalDir, outputRoot, options, name) ?? {
                count: 0,
                message: `Target '${target}' does not use the hook emit path.`,
            }
        );
    } finally {
        rmSync(stageParent, { recursive: true, force: true });
    }
}

// ── Exported Handler Functions ────────────────────────────────────────────

/** Validate a hook definition and return the mapped exit code. */
export async function hookValidate(opts: {
    nameOrPath: string;
    target?: string;
    strict?: boolean;
    json?: boolean;
}): Promise<number | undefined> {
    const result = await validateHook(opts.nameOrPath, opts);
    return reportValidation(result, opts.json);
}

/** Evaluate a hook definition and print the report. */
export async function hookEvaluate(opts: {
    nameOrPath: string;
    target?: string;
    json?: boolean;
    save?: boolean;
    rubric?: string;
    ingest?: string;
}): Promise<number | undefined> {
    const report = await evaluateHook(opts.nameOrPath, opts);
    if (report) {
        const output = formatEvaluationReport(report, opts.json);
        echo(`${output}`);
    }
    return undefined;
}

/** Refine a hook definition — suggest-only (task 0061 decision C). No auto-apply, no save. */
export async function hookRefine(opts: {
    nameOrPath: string;
    target?: string;
    dryRun?: boolean;
}): Promise<number | undefined> {
    await refineHook(opts.nameOrPath, opts);
    return undefined;
}

/** Evolve a hook definition — analyze-only (task 0056 decision C). No apply/history/rollback. */
export async function hookEvolve(opts: {
    name: string;
    target?: string;
    from?: string;
    json?: boolean;
    analyze?: boolean;
}): Promise<number | undefined> {
    await evolveHook(opts.name, opts);
    return undefined;
}

/** Emit a hook definition to a single target. Thin wrapper over the install hook path. */
export async function hookEmit(opts: {
    name: string;
    target?: string;
    global?: boolean;
    dryRun?: boolean;
}): Promise<number | undefined> {
    const result = await emitHook(opts.name, opts);
    echo(result.message);
    return undefined;
}

// ── Register Function ─────────────────────────────────────────────────────

/** Register the hook command group. */
export function registerHook(program: Command): void {
    const cmd = program.command('hook').description('Manage hook definitions');

    addStrictOption(
        addTargetOption(addJsonOption(cmd.command('validate <nameOrPath>').description('Validate a hook file'))),
    ).action(async (nameOrPath: string, opts: { target?: string; strict?: boolean; json?: boolean }) => {
        await runOperation(() => hookValidate({ nameOrPath, ...opts }));
    });

    addEvaluateOptions(
        addSaveOption(
            addTargetOption(
                addJsonOption(
                    cmd
                        .command('evaluate <nameOrPath>')
                        .description(
                            'Evaluate hook quality (use --rubric --json for envelope, --ingest --save to persist scores)',
                        ),
                ),
            ),
        ),
    ).action(
        async (
            nameOrPath: string,
            opts: { target?: string; json?: boolean; save?: boolean; rubric?: string; ingest?: string },
        ) => {
            await runOperation(() => hookEvaluate({ nameOrPath, ...opts }));
        },
    );

    addHookRefineOptions(
        cmd
            .command('refine <nameOrPath>')
            .description('Surface hook quality findings as suggestions (suggest-only, no auto-apply)'),
    ).action(async (nameOrPath: string, opts: { target?: string; dryRun?: boolean }) => {
        await runOperation(() => hookRefine({ nameOrPath, ...opts }));
    });

    addHookEvolveOptions(
        cmd.command('evolve <name>').description('Analyze hook evaluation trends (analyze-only, no apply)'),
    ).action(async (name: string, opts: { target?: string; from?: string; analyze?: boolean; json?: boolean }) => {
        await runOperation(() => hookEvolve({ name, ...opts }));
    });
    addTargetOption(
        cmd
            .command('emit <name>')
            .description('Emit a hook definition to a single target agent (thin wrapper over the install hook path)'),
    )
        .option('--global', 'Install to user-level global directory (default)', true)
        .option('--dry-run', 'Preview without writing files', false)
        .action(async (name: string, opts: { target?: string; global?: boolean; dryRun?: boolean }) => {
            await runOperation(() => hookEmit({ name, ...opts }));
        });

    registerHookRun(cmd);
}
