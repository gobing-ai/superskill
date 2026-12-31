import { resolve as resolvePath } from 'node:path';
import { type GrokBotDoctorReport, getEnvVar, inspectGrokBotTarget, resolveSandRoot } from '@gobing-ai/superskill-core';
import { echo, echoError } from '@gobing-ai/ts-utils';
import type { Command } from 'commander';
import { formatScanDoctorRows, listScanDoctorRows } from '../skillspector-scan';
import { resolveHomeDir } from './install';

function printSlashRegistry(report: GrokBotDoctorReport): void {
    const where = report.slashRegistry.handoffDir ?? 'unresolved Sand root';
    echo(`grok-bot: slash registry: ${report.slashRegistry.status} (handoffs at ${where})`);
    for (const line of report.slashRegistry.guidance) echo(`  ${line}`);
}

function describeValue(value: string | string[] | null): string {
    return value === null ? '' : Array.isArray(value) ? ` = ${value.join(', ')}` : ` = ${value}`;
}

/** Probe-receipt lines (task 0160 / R4): appended after the existing slash-registry lines. */
function printCapabilities(report: GrokBotDoctorReport): void {
    const capabilities = report.capabilities;
    let header = `grok-bot: probe receipt: ${capabilities.state}`;
    if (capabilities.path !== null) header += ` — ${capabilities.path}`;
    if (capabilities.generatedAt !== null) {
        header += ` (${capabilities.generatedAt}${capabilities.state === 'stale' ? ', stale' : ''})`;
    }
    if (capabilities.problem !== null) header += ` — ${capabilities.problem}`;
    echo(header);
    for (const entry of capabilities.entries)
        echo(`grok-bot: probe ${entry.id}: ${entry.status}${describeValue(entry.value)}`);
    if (capabilities.missingIds.length > 0) echo(`grok-bot: probe not reported: ${capabilities.missingIds.join(', ')}`);
    if (report.dataRoot !== null) {
        // Named so an operator can have a Bot produce a receipt at the default location.
        echo(
            'grok-bot: probe guidance: have the Bot read and follow <dataRoot>/workflows/cc-grok-bot-probe/SKILL.md to produce it',
        );
    }
}

function printHuman(report: GrokBotDoctorReport): void {
    if (report.dataRoot === null) {
        echo(`grok-bot: no Sand data root resolved — ${report.issues[0]?.message ?? 'unresolved'}`);
    } else {
        echo(
            `grok-bot: Sand root ${report.dataRoot} (source: ${report.source}${report.creatable ? ', creatable' : ''})`,
        );
        if (!report.issues.length) {
            echo(`grok-bot: OK — workflows at ${report.workflowsDir}`);
        } else {
            for (const issue of report.issues) {
                echo(`grok-bot: [${issue.code}] ${issue.path}`);
                echo(`  ${issue.message}`);
            }
        }
    }
    printSlashRegistry(report);
}

function scanScopeRoots(): string[] {
    const home = resolveHomeDir();
    const cwd = process.cwd();
    const roots = home === cwd ? [home] : [home, cwd];
    try {
        const sand = resolveSandRoot({
            sandData: getEnvVar('SAND_DATA'),
            homeDir: home,
            createMissing: false,
        });
        if (!roots.includes(sand.dataRoot)) roots.push(sand.dataRoot);
    } catch {
        // No Sand root is a normal laptop state; grok-bot-only installs are absent then.
    }
    return roots;
}

function printScanDoctor(json: boolean): boolean {
    const rows = listScanDoctorRows(scanScopeRoots());
    if (json) {
        echo(JSON.stringify({ scans: rows }, null, 2));
    } else {
        for (const line of formatScanDoctorRows(rows)) echo(line);
    }
    return rows.length === 0;
}

/**
 * Register `superskill doctor`: SkillSpector scan health for installed plugins,
 * plus the grok-bot target inspection when `--targets grok-bot` is passed.
 * Exit 0 = healthy, 1 = scan issues or broken grok-bot catalog/root, 2 = usage error.
 */
export function registerDoctor(program: Command): void {
    program
        .command('doctor')
        .description(
            'Read-only health check: SkillSpector scan status for installed plugins, or grok-bot with --targets grok-bot',
        )
        .option(
            '--targets <list>',
            "Optional. Pass 'grok-bot' to inspect the grok-bot Sand target. Omit to list SkillSpector scan health for installed plugins",
        )
        .option('--json', 'Emit the doctor report as JSON', false)
        .option(
            '--receipt <path>',
            'Path to a probe receipt produced by cc-grok-bot-probe (default: <dataRoot>/.superskill/grok-bot/probe/receipt.json)',
        )
        .option(
            '--report-only',
            'Emit one complete JSON health report and exit 0 (requires --targets grok-bot --json, default receipt)',
            false,
        )
        .action((options: { targets?: string; json?: boolean; receipt?: string; reportOnly?: boolean }) => {
            const requested = (options.targets ?? '')
                .split(',')
                .map((t) => t.trim())
                .filter((t) => t.length > 0);
            if (options.reportOnly === true) {
                if (
                    requested.length !== 1 ||
                    requested[0] !== 'grok-bot' ||
                    options.json !== true ||
                    options.receipt !== undefined
                ) {
                    echoError(
                        'Error: superskill doctor --report-only requires --targets grok-bot --json and the default probe receipt',
                    );
                    process.exit(1);
                }
                try {
                    const report = inspectGrokBotTarget({
                        sandData: getEnvVar('SAND_DATA'),
                        homeDir: resolveHomeDir(),
                    });
                    echo(JSON.stringify(report, null, 2));
                } catch (err) {
                    echoError(`Error: ${err instanceof Error ? err.message : String(err)}`);
                    process.exit(1);
                }
                // Let queued stdout writes drain before the process exits.
                return;
            }
            if (requested.length === 0) {
                const healthy = printScanDoctor(options.json === true);
                process.exit(healthy ? 0 : 1);
            }
            if (requested.length !== 1 || requested[0] !== 'grok-bot') {
                echo(
                    'Error: superskill doctor --targets only inspects the grok-bot target. ' +
                        'Pass --targets grok-bot, or omit --targets to list SkillSpector scan health. Other install targets have no doctor.',
                );
                process.exit(2);
            }
            const report = inspectGrokBotTarget({
                sandData: getEnvVar('SAND_DATA'),
                homeDir: resolveHomeDir(),
                receiptPath: options.receipt === undefined ? undefined : resolvePath(options.receipt),
            });
            if (options.json === true) {
                echo(JSON.stringify(report, null, 2));
            } else {
                printHuman(report);
                printCapabilities(report);
            }
            process.exit(report.available ? 0 : 1);
        });
}
