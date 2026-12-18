import {
    addSkills,
    checkSkills,
    listSkills,
    removeSkills,
    type SkillCheckRow,
    type Target,
    updateSkills,
} from '@gobing-ai/superskill-core';
import { echo, echoError } from '@gobing-ai/ts-utils';
import type { Command } from 'commander';
import { evaluate, formatEvaluationReport } from '../operations/evaluate';
import { evolve } from '../operations/evolve';
import { migrateSkills } from '../operations/migrate';
import { packageSkill } from '../operations/package';
import { refine } from '../operations/refine';
import { scaffold } from '../operations/scaffold';
import { type LayoutPolicy, validate } from '../operations/validate';
import {
    addAutoOption,
    addDryRunOption,
    addEvaluateOptions,
    addEvolveOptions,
    addJsonOption,
    addSaveOption,
    addScaffoldOptions,
    addStrictOption,
    addTargetOption,
    parseMargin,
    reportValidation,
    resolveTarget,
    runOperation,
} from './helpers';

/** Validate a raw --invocation-mode CLI value; throws on anything but 'user' / 'model'. */
function parseInvocationMode(value?: string): 'user' | 'model' | undefined {
    if (value === undefined) return undefined;
    if (value === 'user' || value === 'model') return value;
    throw new Error(`Invalid --invocation-mode "${value}". Expected 'user' or 'model'.`);
}

/** Scaffold a skill definition and print the created path. */
export async function skillScaffold(opts: {
    name: string;
    description?: string;
    target?: string;
    output?: string;
    force?: boolean;
    template?: string;
    tools?: string;
    invocationMode?: string;
}): Promise<number | undefined> {
    const target = resolveTarget(opts);
    const createdPath = await scaffold('skill', opts.name, {
        description: opts.description,
        target,
        output: opts.output,
        force: opts.force,
        template: opts.template,
        tools: opts.tools,
        invocationMode: parseInvocationMode(opts.invocationMode),
    });
    echo(`Created: ${createdPath}`);
    return undefined;
}

/** Validate a raw --layout CLI value; throws on anything but 'plugin' / 'portable'. */
function parseLayoutPolicy(value?: string): LayoutPolicy | undefined {
    if (value === undefined) return undefined;
    if (value === 'plugin' || value === 'portable') return value;
    throw new Error(`Invalid --layout "${value}". Expected 'plugin' or 'portable'.`);
}

/** Validate a skill definition and return the mapped exit code. */
export async function skillValidate(opts: {
    nameOrPath: string;
    target?: string;
    strict?: boolean;
    json?: boolean;
    layout?: string;
}): Promise<number | undefined> {
    const target = resolveTarget(opts);
    const layoutPolicy = parseLayoutPolicy(opts.layout);
    const result = await validate('skill', opts.nameOrPath, { target, strict: opts.strict, layoutPolicy });
    return reportValidation(result, opts.json);
}

/** Evaluate a skill definition and print the report. */
export async function skillEvaluate(opts: {
    nameOrPath: string;
    target?: string;
    json?: boolean;
    save?: boolean;
    rubric?: string;
    ingest?: string;
    history?: boolean;
    mcpWorkOrder?: boolean;
    projectRoot?: string;
    publishProjectHistory?: boolean;
}): Promise<number | undefined> {
    const target = resolveTarget(opts);
    const report = await evaluate('skill', opts.nameOrPath, {
        target,
        save: opts.save,
        history: opts.history,
        mcpWorkOrder: opts.mcpWorkOrder,
        publishProjectHistory: opts.publishProjectHistory,
        ...(opts.projectRoot ? { projectRoot: opts.projectRoot } : {}),
        ...(opts.rubric ? { rubric: opts.rubric } : {}),
        ...(opts.ingest ? { ingest: opts.ingest } : {}),
    });
    if (report && !opts.history) {
        const output = formatEvaluationReport(report, opts.json);
        echo(`${output}`);
    }
    return undefined;
}

/** Refine a skill definition with optional automatic fixes. */
export async function skillRefine(opts: {
    nameOrPath: string;
    target?: string;
    auto?: boolean;
    save?: boolean;
    dryRun?: boolean;
}): Promise<number | undefined> {
    const target = resolveTarget(opts);
    await refine('skill', opts.nameOrPath, { target, auto: opts.auto, save: opts.save, dryRun: opts.dryRun });
    return undefined;
}

/** Evolve a skill definition from saved evaluation history. */
export async function skillEvolve(opts: {
    name: string;
    target?: string;
    from?: string;
    proposeOnly?: boolean;
    accept?: string;
    reject?: string;
    json?: boolean;
    ingest?: string;
    margin?: number;
    analyze?: boolean;
    history?: boolean;
    rollback?: string;
    confirm?: boolean;
    evalGate?: boolean;
    prune?: boolean;
    mcpProjectHistory?: boolean;
    projectRoot?: string;
}): Promise<number | undefined> {
    const target = resolveTarget(opts);
    await evolve('skill', opts.name, {
        target,
        from: opts.from,
        proposeOnly: opts.proposeOnly,
        acceptId: opts.accept,
        rejectId: opts.reject,
        json: opts.json,
        ingest: opts.ingest,
        margin: opts.margin,
        analyze: opts.analyze,
        history: opts.history,
        rollback: opts.rollback,
        confirm: opts.confirm,
        evalGate: opts.evalGate,
        prune: opts.prune,
        mcpProjectHistory: opts.mcpProjectHistory,
        ...(opts.projectRoot ? { projectRoot: opts.projectRoot } : {}),
    });
    return undefined;
}

/** Run skill scaffold as a CLI action. */
export async function handleSkillScaffold(
    name: string,
    opts: {
        description?: string;
        target?: string;
        output?: string;
        force?: boolean;
        template?: string;
        tools?: string;
        invocationMode?: string;
    },
): Promise<void> {
    await runOperation(() => skillScaffold({ name, ...opts }));
}

/** Run skill validate as a CLI action. */
export async function handleSkillValidate(
    nameOrPath: string,
    opts: { target?: string; strict?: boolean; json?: boolean; layout?: string },
): Promise<void> {
    await runOperation(() => skillValidate({ nameOrPath, ...opts }));
}
/** Run skill evaluate as a CLI action. */
export async function handleSkillEvaluate(
    nameOrPath: string,
    opts: {
        target?: string;
        json?: boolean;
        save?: boolean;
        rubric?: string;
        ingest?: string;
        history?: boolean;
        mcpWorkOrder?: boolean;
        projectRoot?: string;
        publishProjectHistory?: boolean;
    },
): Promise<void> {
    await runOperation(() => skillEvaluate({ nameOrPath, ...opts }));
}
/** Run skill refine as a CLI action. */
export async function handleSkillRefine(
    nameOrPath: string,
    opts: { target?: string; auto?: boolean; save?: boolean; dryRun?: boolean },
): Promise<void> {
    await runOperation(() => skillRefine({ nameOrPath, ...opts }));
}

/** Run skill evolve as a CLI action. */
export async function handleSkillEvolve(
    name: string,
    opts: {
        target?: string;
        from?: string;
        proposeOnly?: boolean;
        accept?: string;
        reject?: string;
        json?: boolean;
        ingest?: string;
        margin?: number;
        analyze?: boolean;
        history?: boolean;
        rollback?: string;
        confirm?: boolean;
        evalGate?: boolean;
        prune?: boolean;
        mcpProjectHistory?: boolean;
        projectRoot?: string;
    },
): Promise<void> {
    await runOperation(() => skillEvolve({ name, ...opts }));
}

/** Run skill package as a CLI action. */
export async function handleSkillPackage(
    name: string,
    opts: { output?: string; includeCompanions?: boolean },
): Promise<void> {
    await runOperation(async () => {
        const path = await packageSkill(name, opts);
        echo(path);
        return undefined;
    });
}

/** Options for the skill migrate command. */
interface SkillMigrateOptions {
    refine?: boolean;
    ingest?: string;
    target?: string;
    margin?: number;
}

/** Run skill migrate as a CLI action. */
export async function handleSkillMigrate(sourcesAndDest: string[], opts: SkillMigrateOptions): Promise<void> {
    const dest = sourcesAndDest[sourcesAndDest.length - 1];
    const sources = sourcesAndDest.slice(0, -1);
    if (!dest || sources.length === 0) {
        echoError('migrate requires at least one source and a destination');
        process.exit(1);
    }
    const target = resolveTarget(opts);
    await runOperation(async () => {
        const result = await migrateSkills(sources, dest, {
            refine: opts.refine,
            ingest: opts.ingest,
            target,
            margin: opts.margin,
        });
        if (!result.envelopeOut) {
            echo(result.dest);
        }
        return undefined;
    });
}

/** Run skill add as a CLI action. */
export async function handleSkillAdd(
    source: string,
    opts: {
        skill?: string[];
        agent?: string[];
        global?: boolean;
        copy?: boolean;
        yes?: boolean;
        list?: boolean;
        dryRun?: boolean;
        json?: boolean;
        homeDir?: string;
    },
): Promise<void> {
    await runOperation(async () => {
        let targets: Target[] | undefined;
        if (opts.agent && opts.agent.length > 0) {
            targets = opts.agent.flatMap((a) => a.split(',')).map((t) => t.trim() as Target);
        }

        const res = await addSkills(source, {
            skills: opts.skill,
            targets,
            global: opts.global,
            mode: opts.copy ? 'copy' : 'symlink',
            listOnly: opts.list,
            dryRun: opts.dryRun,
            homeDir: opts.homeDir,
        });

        if (opts.json) {
            echo(JSON.stringify(res, null, 2));
            return res.success ? undefined : 1;
        }

        if (!res.success) {
            echoError(res.error || 'Failed to add skills');
            return 1;
        }

        if (res.listOnly && res.discovered) {
            echo(`Discovered ${res.discovered.length} skill(s) in ${source}:`);
            for (const item of res.discovered) {
                echo(`  - ${item.name} (${item.path}): ${item.description}`);
            }
            return undefined;
        }

        if (res.installed) {
            const prefix = res.dryRun ? '[dry-run] Would install' : 'Installed';
            echo(`${prefix} ${res.installed.length} skill(s):`);
            for (const item of res.installed) {
                echo(`  - ${item.name} -> ${item.canonicalPath} (${item.targets.join(', ')})`);
            }
        }
        return undefined;
    });
}

/** Run skill list as a CLI action. */
export async function handleSkillList(opts: { global?: boolean; json?: boolean; homeDir?: string }): Promise<void> {
    await runOperation(async () => {
        const res = await listSkills({ global: opts.global, homeDir: opts.homeDir });
        if (opts.json) {
            echo(JSON.stringify(res, null, 2));
            return undefined;
        }

        if (res.skills.length === 0) {
            echo(`No ${res.scope} skills installed.`);
            return undefined;
        }

        echo(`Installed ${res.scope} skills (${res.skills.length}):`);
        for (const item of res.skills) {
            echo(`  - ${item.name} [${item.source}] (${item.hash.substring(0, 12)})`);
        }
        return undefined;
    });
}

/** Run skill remove as a CLI action. */
export async function handleSkillRemove(
    names: string[],
    opts: { global?: boolean; yes?: boolean; json?: boolean; homeDir?: string },
): Promise<void> {
    await runOperation(async () => {
        const res = await removeSkills(names, { global: opts.global, homeDir: opts.homeDir });
        if (opts.json) {
            echo(JSON.stringify(res, null, 2));
            return res.success ? undefined : 1;
        }

        if (!res.success) {
            echoError('Failed to remove skills');
            return 1;
        }

        echo(`Removed ${res.removed.length} skill(s):`);
        for (const name of res.removed) {
            echo(`  - ${name}`);
        }
        return undefined;
    });
}

/** One text row for a skill check; unchecked/unavailable print as `status: reason`. */
function skillCheckLine(row: SkillCheckRow): string {
    if (row.status === 'unchecked' || row.status === 'unavailable') {
        return `  - ${row.name}: ${row.status}: ${row.reason ?? 'unknown failure'}`;
    }
    const label = row.status === 'stale' ? 'Stale' : 'Up to date';
    return row.reason !== undefined ? `  - ${row.name}: ${label} (${row.reason})` : `  - ${row.name}: ${label}`;
}

/** Aggregate counts behind the skill check JSON summary. */
function summarizeSkillCheck(rows: readonly SkillCheckRow[]): {
    total: number;
    stale: number;
    current: number;
    unchecked: number;
    unavailable: number;
} {
    return {
        total: rows.length,
        stale: rows.filter((row) => row.status === 'stale').length,
        current: rows.filter((row) => row.status === 'current').length,
        unchecked: rows.filter((row) => row.status === 'unchecked').length,
        unavailable: rows.filter((row) => row.status === 'unavailable').length,
    };
}

/** Run skill update as a CLI action. */
export async function handleSkillUpdate(
    names: string[],
    opts: { global?: boolean; yes?: boolean; json?: boolean; homeDir?: string; check?: boolean },
): Promise<void> {
    await runOperation(async () => {
        if (opts.check) {
            const check = await checkSkills(names.length > 0 ? names : undefined, {
                global: opts.global,
                homeDir: opts.homeDir,
            });
            if (opts.json) {
                echo(JSON.stringify({ rows: check.rows, summary: summarizeSkillCheck(check.rows) }, null, 2));
            } else {
                for (const row of check.rows) {
                    echo(skillCheckLine(row));
                }
            }
            if (!check.success && check.rows.length === 0) {
                echoError(check.error ?? 'Failed to check skills');
                return 2;
            }
            // ADR-035 exit contract: 2 unavailable, else 1 stale under --check, else 0.
            if (check.rows.some((row) => row.status === 'unavailable')) return 2;
            return check.rows.some((row) => row.status === 'stale') ? 1 : 0;
        }

        const res = await updateSkills(names.length > 0 ? names : undefined, {
            global: opts.global,
            homeDir: opts.homeDir,
        });
        if (opts.json) {
            echo(JSON.stringify(res, null, 2));
            return res.success ? undefined : 1;
        }

        if (!res.success) {
            echoError(res.error ?? 'Failed to update skills');
            return 1;
        }

        // Task 0135: bucket rows from the structured status — unchecked/unavailable rows must
        // never render as "Up to date" or inflate the changed count.
        const updatedCount = res.updated.filter((item) => item.status === 'updated').length;
        const currentCount = res.updated.filter((item) => item.status === 'current').length;
        echo(`Updated ${updatedCount} skill(s), ${currentCount} up to date:`);
        for (const item of res.updated) {
            const status =
                item.status === 'updated' ? 'Updated' : item.status === 'current' ? 'Up to date' : item.status;
            echo(`  - ${item.name}: ${status} (${item.reason})`);
        }
        return undefined;
    });
}

/** Register the skill command group. */
export function registerSkill(program: Command): void {
    const cmd = program.command('skill').description('Manage skill definitions');

    cmd.command('add <source>')
        .description('Install skills from a local directory or GitHub repository slug/URL')
        .option('-s, --skill <name...>', 'Specific skill name(s) to install')
        .option('-a, --agent <targets...>', 'Target agent(s) to emit to (comma-separated or multiple)')
        .option('-g, --global', 'Install to user-level global directory instead of project-level')
        .option('--copy', 'Force copy mode instead of relative symlinking')
        .option('-y, --yes', 'Non-interactive auto-confirm', true)
        .option('--list', 'List discovered skills without installing')
        .option('--dry-run', 'Preview installation without writing files')
        .option('--json', 'Output structured JSON envelope')
        .action(handleSkillAdd);

    cmd.command('list')
        .description('List installed skills')
        .option('-g, --global', 'List user-level global skills instead of project-level')
        .option('--json', 'Output structured JSON envelope')
        .action(handleSkillList);

    cmd.command('remove <names...>')
        .alias('rm')
        .description('Remove installed skill(s) across all targets and lock files')
        .option('-g, --global', 'Remove from user-level global directories')
        .option('-y, --yes', 'Non-interactive auto-confirm', true)
        .option('--json', 'Output structured JSON envelope')
        .action(handleSkillRemove);

    cmd.command('update [names...]')
        .description('Update installed skill(s) from their source repositories')
        .option('-g, --global', 'Update user-level global skills')
        .option('-y, --yes', 'Non-interactive auto-confirm', true)
        .option('--json', 'Output structured JSON envelope')
        .option('--check', 'Report stale skills without writing files', false)
        .action(handleSkillUpdate);

    addScaffoldOptions(cmd.command('scaffold <name>').description('Create a new skill from template'), true).action(
        handleSkillScaffold,
    );

    addStrictOption(
        addTargetOption(
            addJsonOption(
                cmd
                    .command('validate <nameOrPath>')
                    .description('Validate a skill file')
                    .option('--layout <policy>', "Skill layout policy: 'plugin' or 'portable'"),
            ),
        ),
    ).action(handleSkillValidate);
    addEvaluateOptions(
        addSaveOption(
            addTargetOption(
                addJsonOption(
                    cmd
                        .command('evaluate <nameOrPath>')
                        .description(
                            'Evaluate skill quality (use --rubric --json for envelope, --ingest --save to persist scores)',
                        )
                        .option('--history', 'Show prior evaluation rows from the store')
                        .option(
                            '--mcp-work-order',
                            'Emit a read-only MCP scoring work order for an allowlisted project skill',
                        )
                        .option('--project-root <root>', 'Permitted project root authorizing --mcp-work-order')
                        .option(
                            '--publish-project-history',
                            'Publish an immutable project history snapshot after a successful project-local save',
                        ),
                ),
            ),
        ),
    ).action(handleSkillEvaluate);
    addDryRunOption(
        addSaveOption(
            addTargetOption(
                addAutoOption(cmd.command('refine <nameOrPath>').description('Evaluate and auto-fix a skill')),
            ),
        ),
    ).action(handleSkillRefine);

    addEvolveOptions(
        cmd
            .command('evolve <name>')
            .description('Longitudinal improvement from evaluation history')
            .option(
                '--mcp-project-history',
                'Read-only MCP mode: JSON skill trends from the published project snapshot',
            )
            .option('--project-root <root>', 'Permitted project root authorizing --mcp-project-history'),
    ).action(handleSkillEvolve);

    cmd.command('package <name>')
        .description('Package a skill for distribution')
        .option('-o, --output <dir>', 'Output directory (default: cwd)')
        .option('--include-companions', 'Include companion configs (metadata.openclaw, agents/)')
        .action(handleSkillPackage);
    cmd.command('migrate <sources...>')
        .description('Merge/migrate skills into a destination')
        .option('--refine', 'Route through the generation seam (F023) for content refinement')
        .option('--ingest <file>', 'Agent-authored proposal JSON (apply through the double-loop gate)')
        .option('-t, --target <agent>', 'Target agent platform', 'claude')
        .option('--margin <n>', 'Δ-margin gate threshold (default 0.05)', parseMargin, 0.05)
        .action(handleSkillMigrate);
}
