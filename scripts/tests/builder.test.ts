import { afterAll, afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
    bumpMarketplaceManifests,
    checkCitations,
    checkDimensionDrift,
    checkSkillCitations,
    checkSourcedClaims,
    claimScanMask,
    computeTag,
    countRubricDimensions,
    diskRubricCount,
    type FileResolver,
    findMarketplaceVersionDrift,
    findUncitedClaims,
    findUnpublishableSpecifiers,
    fsLineCount,
    handleMainError,
    main,
    postbuild,
    releaseVersions,
    resolvePublishDeps,
    runBuilderCommand,
    validateVersion,
} from '../builder';

const ROOT = resolve(import.meta.dir, '..', '..');

(function installProcessExitGuard() {
    const origExit = process.exit;
    beforeEach(() => {
        process.exit = ((code?: string | number | null) => {
            throw new Error(`UNGUARDED process.exit(${code}) — mock it in your describe block`);
        }) as typeof process.exit;
    });
    afterAll(() => {
        process.exit = origExit;
    });
})();

afterEach(() => {
    mock.restore();
});

function $rmrf(path: string) {
    try {
        rmSync(path, { recursive: true, force: true });
    } catch {
        /* ok */
    }
}

/** In-memory resolver: any path in `present` exists with the given line count. */
function fakeFs(present: Record<string, number>): FileResolver {
    return {
        exists: (rel) => rel in present,
        lineCount: (rel) => present[rel] ?? 0,
    };
}

/** Resolver that records every `exists` probe, so a test can assert a path was never consulted. */
function recordingFs(present: Record<string, number>): { fs: FileResolver; probed: string[] } {
    const probed: string[] = [];
    return {
        probed,
        fs: {
            exists: (rel) => {
                probed.push(rel);
                return rel in present;
            },
            lineCount: (rel) => present[rel] ?? 0,
        },
    };
}

describe('checkCitations', () => {
    it('flags a citation whose file does not exist (the cc-hooks dead-path defect)', () => {
        const body = 'See `apps/cli/src/quality/dimensions.ts:54` for the dimensions.';
        const findings = checkCitations('SKILL.md', body, fakeFs({}));
        expect(findings).toHaveLength(1);
        expect(findings[0].message).toContain('apps/cli/src/quality/dimensions.ts');
        expect(findings[0].message).toContain('does not exist');
    });

    it('flags a citation whose line is past end of file', () => {
        const body = 'Schema at `packages/core/src/rubrics/command.yaml:9999`.';
        const fs = fakeFs({ 'packages/core/src/rubrics/command.yaml': 53 });
        const findings = checkCitations('SKILL.md', body, fs);
        expect(findings).toHaveLength(1);
        expect(findings[0].message).toContain('file has 53 lines');
    });

    it('passes when the file exists and the line is in range', () => {
        const body = 'Defined at `packages/core/src/quality/hook.ts:226`.';
        const fs = fakeFs({ 'packages/core/src/quality/hook.ts': 300 });
        expect(checkCitations('SKILL.md', body, fs)).toHaveLength(0);
    });

    it('ignores illustrative placeholder paths outside resolvable roots', () => {
        const body = 'Run `bash examples/validate.sh` and edit `agents/my-agent.md`.';
        // Neither path is under a resolvable prefix, so neither is checked.
        expect(checkCitations('SKILL.md', body, fakeFs({}))).toHaveLength(0);
    });

    it('reports a vendor reference identically whether or not the local tree has it (AC2)', () => {
        const vendorPath = 'vendors/rulesync/src/types/hooks.ts';
        const body = 'The hook model lives at `vendors/rulesync/src/types/hooks.ts:49`.';
        // Same body, two resolver fixtures — the verdict must not depend on the local tree.
        for (const present of [{ [vendorPath]: 400 }, {}]) {
            const { fs, probed } = recordingFs(present);
            const findings = checkCitations('SKILL.md', body, fs);
            expect(findings).toHaveLength(1);
            expect(findings[0].message).toStartWith('vendor boundary:');
            expect(findings[0].message).toContain(vendorPath);
            expect(findings[0].message).not.toContain('dead citation');
            // A boundary verdict never consults the filesystem.
            expect(probed).not.toContain(vendorPath);
        }
    });

    it('reports a directory-style vendor reference with no file extension (AC3)', () => {
        const body = 'Study the feature layout under `vendors/rulesync/src/features/skills/` before editing.';
        const findings = checkCitations('SKILL.md', body, fakeFs({}));
        expect(findings).toHaveLength(1);
        expect(findings[0].message).toStartWith('vendor boundary:');
        expect(findings[0].message).toContain('vendors/rulesync/src/features/skills/');
    });

    it('passes a body whose only citations are shipped anchors (AC1 content shape)', () => {
        const body =
            'Emitted from `packages/core/src/quality/hook.ts:10` and `packages/core/src/content/hook-events.ts:16`.';
        const fs = fakeFs({ 'packages/core/src/quality/hook.ts': 300, 'packages/core/src/content/hook-events.ts': 40 });
        expect(checkCitations('SKILL.md', body, fs)).toHaveLength(0);
    });

    it('does not fire on a hyphen-adjacent lookalike segment (AC2 residual-proof negative)', () => {
        // The body carries the trigger half (`vendors/` inside `multi-vendors/`) and still asserts
        // "does not fire": only the leading boundary distinguishes the two, so `\b` would fail here.
        const body = 'See `multi-vendors/registry.ts` for the legacy loader.';
        expect(checkCitations('SKILL.md', body, fakeFs({}))).toHaveLength(0);
    });

    it('still fires on a mid-path vendor segment (AC2)', () => {
        const findings = checkCitations('SKILL.md', 'Repo layout: `plugins/foo/vendors/x.ts`', fakeFs({}));
        expect(findings.some((f) => f.message.startsWith('vendor boundary: vendors/x.ts'))).toBe(true);
    });

    it('reports a mid-path vendor citation once, as a boundary finding, never also as dead (AC2)', () => {
        const { fs, probed } = recordingFs({});
        const findings = checkCitations('SKILL.md', 'See `plugins/foo/vendors/x.ts:12`', fs);
        expect(findings).toHaveLength(1);
        expect(findings[0]?.message).toStartWith('vendor boundary:');
        expect(probed).not.toContain('plugins/foo/vendors/x.ts');
    });
});

describe('checkDimensionDrift', () => {
    const rubricOf = (counts: Record<string, number>) => (t: string) => counts[t] ?? -1;

    it('flags a stale dimension count (the cc-commands "10 dimensions" defect)', () => {
        const body = 'Evaluate quality across 10 dimensions.';
        const findings = checkDimensionDrift('SKILL.md', body, 'cc-commands', rubricOf({ command: 5 }));
        expect(findings).toHaveLength(1);
        expect(findings[0].message).toContain('claims "10 dimensions"');
        expect(findings[0].message).toContain('command.yaml defines 5');
    });

    it('passes when the claimed count matches the rubric', () => {
        const body = 'Scored across 5 rubric dimensions.';
        expect(checkDimensionDrift('SKILL.md', body, 'cc-commands', rubricOf({ command: 5 }))).toHaveLength(0);
    });

    it('skips skills that document no rubric', () => {
        const body = 'This skill mentions 99 dimensions of nothing.';
        expect(checkDimensionDrift('SKILL.md', body, 'unmapped-skill', rubricOf({}))).toHaveLength(0);
    });

    it('skips when the rubric is absent (count <= 0)', () => {
        const body = 'Scored across 10 dimensions.';
        expect(checkDimensionDrift('SKILL.md', body, 'cc-agents', rubricOf({ agent: -1 }))).toHaveLength(0);
    });
});

describe('countRubricDimensions', () => {
    it('counts `- name:` entries regardless of indentation', () => {
        const yaml = ['dimensions:', '  - name: completeness', '  - name: clarity', '  - name: model-fit'].join('\n');
        expect(countRubricDimensions(yaml)).toBe(3);
    });

    it('returns 0 for a rubric with no dimensions', () => {
        expect(countRubricDimensions('version: 1\ntype: skill\n')).toBe(0);
    });
});

describe('postbuild', () => {
    const tmp = '/tmp/superskill-postbuild-test.js';

    afterEach(async () => {
        try {
            await Bun.file(tmp).delete();
        } catch {
            /* ok */
        }
    });

    it('prepends a shebang when the file lacks one', async () => {
        await Bun.write(tmp, 'console.log("hi");\n');
        await postbuild(tmp);
        const content = await Bun.file(tmp).text();
        expect(content).toBe('#!/usr/bin/env bun\nconsole.log("hi");\n');
    });

    it('is idempotent — does not add a second shebang', async () => {
        await Bun.write(tmp, '#!/usr/bin/env bun\nconsole.log("ok");\n');
        await postbuild(tmp);
        const content = await Bun.file(tmp).text();
        expect(content).toBe('#!/usr/bin/env bun\nconsole.log("ok");\n');
    });

    it('prepends shebang to an empty file', async () => {
        await Bun.write(tmp, '');
        await postbuild(tmp);
        const content = await Bun.file(tmp).text();
        expect(content).toBe('#!/usr/bin/env bun\n');
    });
});

describe('diskRubricCount', () => {
    it('returns the real dimension count for an existing rubric', () => {
        // skill.yaml is a known rubric with 5 dimensions
        const count = diskRubricCount('skill');
        expect(count).toBeGreaterThan(0);
    });

    it('returns -1 for a non-existent rubric', () => {
        expect(diskRubricCount('nonexistent-xyz')).toBe(-1);
    });
});

describe('fsLineCount', () => {
    it('returns the line count of a real file', () => {
        // apps/cli/package.json is known to exist and have multiple lines
        const count = fsLineCount('apps/cli/package.json');
        expect(count).toBeGreaterThan(0);
    });
});

describe('checkCitations — edge cases', () => {
    it('flags a citation without line number when the file does not exist', () => {
        const body = 'Import from `packages/core/src/missing.ts`.';
        const findings = checkCitations('SKILL.md', body, fakeFs({}));
        expect(findings).toHaveLength(1);
        expect(findings[0].message).toContain('does not exist');
    });

    it('passes a citation without line number when the file exists', () => {
        const body = 'See `packages/core/src/quality/hook.ts`.';
        expect(checkCitations('SKILL.md', body, fakeFs({ 'packages/core/src/quality/hook.ts': 300 }))).toHaveLength(0);
    });

    it('flags multiple dead citations independently', () => {
        const body = 'A: `apps/cli/src/a.ts:1` and B: `apps/cli/src/b.ts:2`.';
        const findings = checkCitations('SKILL.md', body, fakeFs({}));
        expect(findings).toHaveLength(2);
    });
});

describe('checkDimensionDrift — edge cases', () => {
    const rubricOf = (counts: Record<string, number>) => (t: string) => counts[t] ?? -1;

    it('flags all mismatched dimension claims in one body', () => {
        const body = 'First: 10 dimensions. Second: 7 dimensions.';
        const findings = checkDimensionDrift('SKILL.md', body, 'cc-commands', rubricOf({ command: 5 }));
        expect(findings).toHaveLength(2);
    });

    it('does not flag when no dimension claim exists', () => {
        const body = 'This skill has no dimension count claim at all.';
        expect(checkDimensionDrift('SKILL.md', body, 'cc-skills', rubricOf({ skill: 5 }))).toHaveLength(0);
    });
});

describe('countRubricDimensions — edge cases', () => {
    it('ignores non-name list entries like `- weight:`', () => {
        const yaml = ['dimensions:', '  - name: completeness', '  - weight: 0.25', '  - name: clarity'].join('\n');
        expect(countRubricDimensions(yaml)).toBe(2);
    });
});

describe('checkSkillCitations — integration', () => {
    const fixturesDir = '/tmp/superskill-citation-test';
    const skillPath = `${fixturesDir}/test-skill/SKILL.md`;
    let exitSpy: ReturnType<typeof mock>;
    let logSpy: ReturnType<typeof spyOn<typeof console, 'log'>>;
    let errorSpy: ReturnType<typeof spyOn<typeof console, 'error'>>;
    const origExit = process.exit;

    beforeEach(async () => {
        // Ensure clean fixture dir using Bun file APIs
        try {
            await $rmrf(fixturesDir);
        } catch {
            /* ok */
        }
        await Bun.write(`${fixturesDir}/test-skill/.gitkeep`, '');
        // Mock process.exit so fail() throws instead of killing the runner
        exitSpy = mock(() => {
            throw new Error('process.exit mocked');
        });
        process.exit = exitSpy as unknown as typeof process.exit;
        logSpy = spyOn(console, 'log').mockImplementation(() => {});
        errorSpy = spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => {
        process.exit = origExit;
    });

    afterAll(async () => {
        try {
            await $rmrf(fixturesDir);
        } catch {
            /* ok */
        }
    });

    it('passes when the glob matches no files (empty findings)', () => {
        // Glob that matches nothing — no skill files to scan
        expect(() => checkSkillCitations(`${fixturesDir}/nonexistent-*/SKILL.md`)).not.toThrow();
        expect(exitSpy).not.toHaveBeenCalled();
        expect(logSpy).toHaveBeenCalledWith(
            `OK: skill citations resolve and dimension claims match rubrics (${fixturesDir}/nonexistent-*/SKILL.md)`,
        );
    });

    it('detects a dead citation in a fixture skill and calls fail', async () => {
        // Write a fixture SKILL.md with a dead citation path
        const deadPath = 'packages/core/src/nonexistent-file-xyz.ts';
        await Bun.write(skillPath, `# Test Skill\n\nSee \`${deadPath}:42\` for details.\n`);
        expect(() => checkSkillCitations(`${fixturesDir}/*/SKILL.md`)).toThrow('process.exit mocked');
        expect(exitSpy).toHaveBeenCalledTimes(1);
        expect(exitSpy).toHaveBeenCalledWith(1);
        expect(logSpy).toHaveBeenCalledWith(
            `${fixturesDir}/test-skill/SKILL.md: dead citation: ${deadPath} (file does not exist)`,
        );
        expect(errorSpy).toHaveBeenCalledWith('\n1 citation/drift finding(s).');
    });

    it('reports a vendor citation in an agent document when the agent glob is in scope (AC4)', async () => {
        const agentPath = `${fixturesDir}/test-plugin/agents/expert-hook.md`;
        await Bun.write(agentPath, '# Expert hook\n\nSee `vendors/rulesync/src/types/hooks.ts:49` for the model.\n');

        expect(() =>
            checkSkillCitations([`${fixturesDir}/*/skills/*/SKILL.md`, `${fixturesDir}/*/agents/*.md`]),
        ).toThrow('process.exit mocked');

        expect(exitSpy).toHaveBeenCalledWith(1);
        const printed = logSpy.mock.calls.map((call) => String(call[0])).join('\n');
        expect(printed).toContain(`${agentPath}: vendor boundary:`);
        expect(errorSpy).toHaveBeenCalledWith('\n1 citation/drift finding(s).');
    });
});

describe('validateVersion', () => {
    it('returns null for valid semver', () => {
        expect(validateVersion('0.1.0')).toBeNull();
        expect(validateVersion('1.2.3')).toBeNull();
        expect(validateVersion('0.2.0-beta.1')).toBeNull();
    });

    it('returns error for non-semver strings', () => {
        const err = validateVersion('not-a-version');
        expect(err).not.toBeNull();
        expect(err).toContain('Invalid version');
        expect(err).toContain('not-a-version');
    });

    it('returns error for partial semver', () => {
        expect(validateVersion('1.0')).not.toBeNull();
        expect(validateVersion('v1.0.0')).not.toBeNull();
    });
});

describe('computeTag', () => {
    it('returns the scoped tag name', () => {
        expect(computeTag('0.2.0')).toBe('@gobing-ai/superskill-v0.2.0');
    });

    it('handles pre-release versions', () => {
        expect(computeTag('0.2.0-beta.1')).toBe('@gobing-ai/superskill-v0.2.0-beta.1');
    });
});

describe('bumpMarketplaceManifests', () => {
    const marketplaceJson = `${JSON.stringify(
        {
            name: 'superskill',
            plugins: [{ name: 'cc', version: '0.1.8', source: './plugins/cc' }],
        },
        null,
        4,
    )}\n`;

    it('returns null marketplace for null input', () => {
        const result = bumpMarketplaceManifests(null, '0.2.0');
        expect(result.marketplace).toBeNull();
        expect(result.paths).toEqual([]);
    });

    it('updates all plugin entry versions and returns paths', () => {
        const result = bumpMarketplaceManifests(marketplaceJson, '0.2.0');
        expect(result.marketplace).not.toBeNull();
        const parsed = JSON.parse(result.marketplace as string);
        expect(parsed.plugins[0].version).toBe('0.2.0');
        expect(result.paths).toEqual(['./plugins/cc/plugin.json']);
    });

    it('returns original text when version already matches', () => {
        const already = `${JSON.stringify(
            {
                name: 'superskill',
                plugins: [{ name: 'cc', version: '0.2.0', source: './plugins/cc' }],
            },
            null,
            4,
        )}\n`;
        const result = bumpMarketplaceManifests(already, '0.2.0');
        expect(result.marketplace).toBe(already);
        expect(result.paths).toEqual([]);
    });

    it('handles marketplace with no plugins array', () => {
        const empty = `${JSON.stringify({ name: 'superskill' }, null, 4)}\n`;
        const result = bumpMarketplaceManifests(empty, '0.2.0');
        expect(result.marketplace).toBe(empty);
        expect(result.paths).toEqual([]);
    });
});

// DISABLED 2026-09-13: bump-ver/drop-tags release flow is commented out in scripts/builder.ts.
// Restore these suites together with the source (git history has the originals).
// describe('bumpPackageVersion', () => {
//     const original = `${JSON.stringify({ name: '@gobing-ai/superskill', version: '0.1.8' }, null, 4)}\n`;
//
//     it('returns the updated JSON with new version and old version', () => {
//         const { updated, oldVer } = bumpPackageVersion(original, '0.2.0');
//         expect(oldVer).toBe('0.1.8');
//         const parsed = JSON.parse(updated);
//         expect(parsed.version).toBe('0.2.0');
//     });
//
//     it('preserves other fields in the package.json', () => {
//         const withExtra = `${JSON.stringify({ name: 'test', version: '1.0.0', description: 'hello' }, null, 4)}\n`;
//         const { updated } = bumpPackageVersion(withExtra, '2.0.0');
//         const parsed = JSON.parse(updated);
//         expect(parsed.description).toBe('hello');
//         expect(parsed.name).toBe('test');
//     });
// });
//
// describe('release helpers', () => {
//     const manifestPaths = [
//         resolve(ROOT, 'apps/cli/package.json'),
//         resolve(ROOT, '.claude-plugin/marketplace.json'),
//         resolve(ROOT, 'plugins/cc/plugin.json'),
//     ];
//
//     it('bumpVersion updates manifests, creates commit/tag, and prints push instructions', async () => {
//         const snapshots = manifestPaths.map(captureFile);
//         const { calls, shell } = spyShell();
//         const logs: string[] = [];
//         spyOn(console, 'log').mockImplementation((message?: unknown) => {
//             logs.push(String(message ?? ''));
//         });
//
//         try {
//             await bumpVersion('0.9.9-test.1', false, shell);
//
//             expect(JSON.parse(readFileSync(manifestPaths[0], 'utf-8')).version).toBe('0.9.9-test.1');
//             expect(JSON.parse(readFileSync(manifestPaths[1], 'utf-8')).plugins[0].version).toBe('0.9.9-test.1');
//             expect(JSON.parse(readFileSync(manifestPaths[2], 'utf-8')).version).toBe('0.9.9-test.1');
//             expect(calls.some((call) => call.includes('@gobing-ai/superskill-v0.9.9-test.1'))).toBeTrue();
//             expect(calls.some((call) => call.startsWith('git add '))).toBeTrue();
//             expect(calls.some((call) => call.startsWith('git commit -m chore: release'))).toBeTrue();
//             expect(calls.some((call) => call.startsWith('git tag -a @gobing-ai/superskill-v0.9.9-test.1'))).toBeTrue();
//             expect(calls.some((call) => call.startsWith('git push '))).toBeFalse();
//             expect(logs.join('\n')).toContain('To push now:');
//         } finally {
//             restoreFiles(snapshots);
//         }
//     });
//
//     it('bumpVersion pushes commit and tag when requested', async () => {
//         const snapshots = manifestPaths.map(captureFile);
//         const { calls, shell } = spyShell();
//         spyOn(console, 'log').mockImplementation(() => {});
//
//         try {
//             await bumpVersion('0.9.9-test.2', true, shell);
//             expect(calls).toContain('git push origin main');
//             expect(calls).toContain('git push origin @gobing-ai/superskill-v0.9.9-test.2');
//         } finally {
//             restoreFiles(snapshots);
//         }
//     });
//
//     it('warns when a plugin.json is missing (cover continue branch)', async () => {
//         const snapshots = manifestPaths.map(captureFile);
//         const { shell } = spyShell();
//         const warns: string[] = [];
//         spyOn(console, 'log').mockImplementation(() => {});
//         spyOn(console, 'warn').mockImplementation((message?: unknown) => {
//             warns.push(String(message ?? ''));
//         });
//
//         // Temporarily hide the plugin.json so existsSync returns false
//         const pluginJsonPath = manifestPaths[2];
//         const backupPath = `${pluginJsonPath}.bak`;
//         renameSync(pluginJsonPath, backupPath);
//
//         try {
//             await bumpVersion('0.9.9-test.3', false, shell);
//             expect(warns.some((w) => w.includes('plugin.json not found'))).toBeTrue();
//         } finally {
//             // Restore plugin.json before restoreFiles (which expects it to exist)
//             if (existsSync(backupPath)) renameSync(backupPath, pluginJsonPath);
//             restoreFiles(snapshots);
//         }
//     });
//
//     it('dropTags deletes local and optional remote tags without throwing on missing tags', async () => {
//         const { calls, nothrow, shell } = spyShell();
//         spyOn(console, 'log').mockImplementation(() => {});
//
//         await dropTags('0.9.9-test.3', false, shell);
//         await dropTags('0.9.9-test.4', true, shell);
//
//         expect(calls).toEqual([
//             'git tag -d @gobing-ai/superskill-v0.9.9-test.3',
//             'git tag -d @gobing-ai/superskill-v0.9.9-test.4',
//             'git push origin :refs/tags/@gobing-ai/superskill-v0.9.9-test.4',
//         ]);
//         expect(nothrow).toHaveBeenCalledTimes(3);
//     });
// });

describe('runBuilderCommand', () => {
    const originalArgv = process.argv;

    afterEach(() => {
        process.argv = originalArgv;
    });

    // DISABLED 2026-09-13: dispatch cases commented out in scripts/builder.ts — restore with source.
    //     it('dispatches bump-version aliases with push', async () => {
    //         const snapshots = manifestPaths.map(captureFile);
    //         const { calls, shell } = spyShell();
    //         spyOn(console, 'log').mockImplementation(() => {});
    //         try {
    //             await runBuilderCommand(['bump-version', '0.9.9-test.5', '--push'], shell);
    //             expect(calls).toContain('git push origin main');
    //         } finally {
    //             restoreFiles(snapshots);
    //         }
    //     });
    //
    //     it('dispatches drop-tags remote mode', async () => {
    //         const { calls, shell } = spyShell();
    //         spyOn(console, 'log').mockImplementation(() => {});
    //
    //         await runBuilderCommand(['drop-tags', '0.9.9-test.6', '--remote'], shell);
    //
    //         expect(calls).toContain('git push origin :refs/tags/@gobing-ai/superskill-v0.9.9-test.6');
    //     });

    it('dispatches postbuild', async () => {
        const tmp = '/tmp/superskill-main-postbuild-test.js';
        try {
            await Bun.write(tmp, 'console.log("main");\n');
            await runBuilderCommand(['postbuild', tmp]);
            expect(await Bun.file(tmp).text()).toBe('#!/usr/bin/env bun\nconsole.log("main");\n');
        } finally {
            try {
                await Bun.file(tmp).delete();
            } catch {
                /* ok */
            }
        }
    });

    it('dispatches check-skill-citations with a safe glob', async () => {
        spyOn(console, 'log').mockImplementation(() => {});

        // Use a relative glob that matches nothing so we don't scan real skills
        await runBuilderCommand(['check-skill-citations', 'nonexistent-test-glob-xyz/*/SKILL.md']);
    });

    it('defaults to scanning both skills and agent documents (AC4)', async () => {
        const logSpy = spyOn(console, 'log').mockImplementation(() => {});

        await runBuilderCommand(['check-skill-citations']);

        const printed = logSpy.mock.calls.map((call) => String(call[0])).join('\n');
        expect(printed).toContain('OK: skill citations resolve and dimension claims match rubrics');
        expect(printed).toContain('plugins/*/skills/*/SKILL.md');
        expect(printed).toContain('plugins/*/agents/*.md');
    });

    it('fails on missing arguments and unknown commands', async () => {
        const exits: number[] = [];
        spyOn(console, 'error').mockImplementation(() => {});
        spyOn(process, 'exit').mockImplementation((code?: string | number | null) => {
            exits.push(Number(code));
            throw new Error('process.exit mocked');
        });

        await expect(runBuilderCommand(['bump-ver'])).rejects.toThrow('process.exit mocked');

        await expect(runBuilderCommand(['drop-tags'])).rejects.toThrow('process.exit mocked');

        await expect(runBuilderCommand(['postbuild'])).rejects.toThrow('process.exit mocked');

        await expect(runBuilderCommand(['unknown'])).rejects.toThrow('process.exit mocked');

        expect(exits).toEqual([1, 1, 1, 1]);
    });
});

describe('main', () => {
    const origArgv = process.argv;

    afterEach(() => {
        process.argv = origArgv;
    });

    it('delegates to runBuilderCommand with process.argv', async () => {
        spyOn(console, 'log').mockImplementation(() => {});
        process.argv = ['node', 'builder.ts', 'check-skill-citations', 'nonexistent-test-glob-xyz/*/SKILL.md'];

        await main();
        // No findings for a non-matching glob — resolves without error
    });
});

describe('handleMainError', () => {
    it('calls fail with the error message', () => {
        spyOn(console, 'error').mockImplementation(() => {});
        spyOn(process, 'exit').mockImplementation((code?: string | number | null) => {
            throw new Error(`exit ${code}`);
        });

        expect(() => handleMainError(new Error('boom'))).toThrow('exit 1');
    });

    it('converts non-Error values to string', () => {
        spyOn(console, 'error').mockImplementation(() => {});
        spyOn(process, 'exit').mockImplementation((code?: string | number | null) => {
            throw new Error(`exit ${code}`);
        });

        expect(() => handleMainError('raw string')).toThrow('exit 1');
    });
});

describe('findUnpublishableSpecifiers — publish-manifest guard (task 0074)', () => {
    // WHY: npm publishes package.json verbatim; a `catalog:`/`workspace:` specifier resolves only
    // inside this monorepo, so a published manifest carrying one is uninstallable for consumers
    // (shipped live in 0.2.14–0.2.16: `error: @gobing-ai/ts-utils@catalog: failed to resolve`).
    it('flags catalog: specifiers in dependencies (legacy: no catalog arg)', () => {
        const offenders = findUnpublishableSpecifiers(
            JSON.stringify({ dependencies: { '@gobing-ai/ts-utils': 'catalog:', commander: '^14.0.0' } }),
        );
        expect(offenders).toEqual(['dependencies.@gobing-ai/ts-utils: "catalog:"']);
    });

    it('accepts catalog: deps that resolve through the root workspaces.catalog', () => {
        const offenders = findUnpublishableSpecifiers(
            JSON.stringify({ dependencies: { '@gobing-ai/ts-utils': 'catalog:', commander: '^14.0.0' } }),
            { '@gobing-ai/ts-utils': '^0.4.56' },
        );
        expect(offenders).toEqual([]);
    });

    it('flags catalog: deps whose name is missing from the root workspaces.catalog', () => {
        const offenders = findUnpublishableSpecifiers(
            JSON.stringify({ dependencies: { 'pkg-not-in-catalog': 'catalog:' } }),
            { '@gobing-ai/ts-utils': '^0.4.56' },
        );
        expect(offenders).toEqual([
            'dependencies.pkg-not-in-catalog: "catalog:" (no entry in root workspaces.catalog)',
        ]);
    });

    it('flags workspace: specifiers in peerDependencies and optionalDependencies', () => {
        const offenders = findUnpublishableSpecifiers(
            JSON.stringify({
                peerDependencies: { '@gobing-ai/superskill-core': 'workspace:*' },
                optionalDependencies: { '@gobing-ai/ts-db': 'catalog:' },
            }),
        );
        expect(offenders).toContain('peerDependencies.@gobing-ai/superskill-core: "workspace:*"');
        expect(offenders).toContain('optionalDependencies.@gobing-ai/ts-db: "catalog:"');
    });

    it('exempts devDependencies — consumers never install them', () => {
        const offenders = findUnpublishableSpecifiers(
            JSON.stringify({ devDependencies: { '@gobing-ai/superskill-core': 'workspace:*' } }),
        );
        expect(offenders).toEqual([]);
    });

    it('passes a clean manifest with concrete versions', () => {
        const offenders = findUnpublishableSpecifiers(
            JSON.stringify({ dependencies: { '@gobing-ai/ts-utils': '^0.4.6' } }),
        );
        expect(offenders).toEqual([]);
    });
});

describe('findMarketplaceVersionDrift — stale packed manifest guard (task 0113 R5)', () => {
    // WHY: `.claude-plugin/marketplace.json` is a build-time copy into the published package, so a
    // version that lags `apps/cli/package.json` ships silently and advertises the wrong plugin
    // version to Claude Code. Measured live: tarball manifest 0.3.11 against package 0.3.12.
    it('flags a plugin entry whose version lags the package version', () => {
        const drift = findMarketplaceVersionDrift(
            JSON.stringify({ plugins: [{ name: 'cc', version: '0.3.11' }] }),
            '0.3.12',
        );
        expect(drift).toEqual(['plugin "cc": 0.3.11 (package is 0.3.12)']);
    });

    it('passes when every plugin entry matches the package version', () => {
        const drift = findMarketplaceVersionDrift(
            JSON.stringify({ plugins: [{ name: 'cc', version: '0.3.12' }] }),
            '0.3.12',
        );
        expect(drift).toEqual([]);
    });

    it('treats an absent marketplace manifest as no drift', () => {
        expect(findMarketplaceVersionDrift(null, '0.3.12')).toEqual([]);
    });
});

describe('runBuilderCommand — check-publish-manifest', () => {
    it('passes on the real apps/cli manifest (the published workspace must stay publishable)', async () => {
        const info = spyOn(console, 'log').mockImplementation(() => {});
        await runBuilderCommand(['check-publish-manifest', 'apps/cli/package.json']);
        expect(info.mock.calls.flat().join('\n')).toContain('publishable');
    });

    it('fails loudly when the manifest carries a workspace-only specifier', async () => {
        spyOn(console, 'error').mockImplementation(() => {});
        spyOn(process, 'exit').mockImplementation((code?: string | number | null) => {
            throw new Error(`exit ${code}`);
        });
        const tmp = resolve(ROOT, 'scripts/tests/.tmp-bad-manifest.json');
        writeFileSync(tmp, JSON.stringify({ dependencies: { x: 'catalog:' } }));
        try {
            await expect(
                runBuilderCommand(['check-publish-manifest', 'scripts/tests/.tmp-bad-manifest.json']),
            ).rejects.toThrow('exit 1');
        } finally {
            rmSync(tmp, { force: true });
        }
    });
});

describe('resolvePublishDeps — catalog: → root catalog expansion (spur-new parity)', () => {
    // WHY: the source manifest carries `catalog:` references for centralized versioning; this
    // helper is what `resolve-publish-deps` calls before `npm publish` reads the manifest, so the
    // published package ships concrete semver ranges while the source stays single-source-of-truth.
    it('expands catalog: deps to concrete semver ranges', () => {
        const manifest = JSON.stringify({
            dependencies: { '@gobing-ai/ts-utils': 'catalog:', commander: '^14.0.0' },
        });
        const { resolved, changed, missing } = resolvePublishDeps(manifest, {
            '@gobing-ai/ts-utils': '^0.4.56',
        });
        expect(changed).toBe(1);
        expect(missing).toEqual([]);
        const parsed = JSON.parse(resolved) as { dependencies: Record<string, string> };
        expect(parsed.dependencies['@gobing-ai/ts-utils']).toBe('^0.4.56');
        expect(parsed.dependencies.commander).toBe('^14.0.0');
    });

    it('reports missing catalog entries without mutating the manifest', () => {
        const manifest = JSON.stringify({ dependencies: { 'pkg-not-in-catalog': 'catalog:' } });
        const { changed, missing } = resolvePublishDeps(manifest, { '@gobing-ai/ts-utils': '^0.4.56' });
        expect(changed).toBe(0);
        expect(missing).toEqual(['dependencies.pkg-not-in-catalog']);
    });

    it('expands across dependencies, peerDependencies, and optionalDependencies', () => {
        const manifest = JSON.stringify({
            dependencies: { a: 'catalog:' },
            peerDependencies: { b: 'catalog:' },
            optionalDependencies: { c: 'catalog:' },
            devDependencies: { d: 'catalog:' },
        });
        const { changed, missing } = resolvePublishDeps(manifest, {
            a: '^1.0.0',
            b: '^2.0.0',
            c: '^3.0.0',
            d: '^4.0.0',
        });
        // devDependencies are exempt: consumers never install them, and the monorepo's own Bun
        // install already resolves `catalog:` natively for the local workspace.
        expect(changed).toBe(3);
        expect(missing).toEqual([]);
        const parsed = JSON.parse(manifest) as {
            dependencies: Record<string, string>;
            devDependencies: Record<string, string>;
        };
        // Source manifest is unmodified — devDependencies still carry the literal `catalog:`
        // reference, which is fine for the local monorepo resolver.
        expect(parsed.devDependencies.d).toBe('catalog:');
    });

    it('leaves workspace: and concrete versions untouched', () => {
        const manifest = JSON.stringify({
            dependencies: {
                '@gobing-ai/superskill-core': 'workspace:*',
                '@gobing-ai/ts-utils': 'catalog:',
                commander: '^14.0.0',
            },
        });
        const { changed } = resolvePublishDeps(manifest, { '@gobing-ai/ts-utils': '^0.4.56' });
        expect(changed).toBe(1);
    });

    it('returns changed=0 with empty deps fields', () => {
        const manifest = JSON.stringify({ name: 'x', version: '0.0.0' });
        const { changed, missing } = resolvePublishDeps(manifest, { '@gobing-ai/ts-utils': '^0.4.56' });
        expect(changed).toBe(0);
        expect(missing).toEqual([]);
    });
});

describe('runBuilderCommand — resolve-publish-deps', () => {
    it('expands catalog: deps and writes a backup alongside the manifest', async () => {
        const tmp = resolve(ROOT, 'scripts/tests/.tmp-resolve-manifest.json');
        const backup = `${tmp}.bak`;
        const original = JSON.stringify({
            name: 'x',
            version: '0.0.0',
            dependencies: { '@gobing-ai/ts-utils': 'catalog:' },
        });
        writeFileSync(tmp, original);
        const info = spyOn(console, 'log').mockImplementation(() => {});
        try {
            // @gobing-ai/ts-utils IS in the real root catalog — resolution should succeed.
            await runBuilderCommand(['resolve-publish-deps', 'scripts/tests/.tmp-resolve-manifest.json']);
            const after = readFileSync(tmp, 'utf-8');
            expect(after).not.toBe(original);
            // Resolution copies the root catalog entry verbatim (which may be exact-pinned), so
            // assert against the catalog rather than assuming a caret range.
            const catalog = (
                JSON.parse(readFileSync(resolve(ROOT, 'package.json'), 'utf-8')) as {
                    workspaces?: { catalog?: Record<string, string> };
                }
            ).workspaces?.catalog;
            expect(JSON.parse(after).dependencies['@gobing-ai/ts-utils']).toBe(catalog?.['@gobing-ai/ts-utils']);
            expect(readFileSync(backup, 'utf-8')).toBe(original);
            expect(info.mock.calls.flat().join('\n')).toContain('resolved');
        } finally {
            rmSync(tmp, { force: true });
            rmSync(backup, { force: true });
        }
    });

    it('fails loudly when a catalog: dep has no root catalog entry', async () => {
        const tmp = resolve(ROOT, 'scripts/tests/.tmp-resolve-missing.json');
        writeFileSync(tmp, JSON.stringify({ dependencies: { 'pkg-not-in-catalog': 'catalog:' } }));
        spyOn(console, 'error').mockImplementation(() => {});
        spyOn(process, 'exit').mockImplementation((code?: string | number | null) => {
            throw new Error(`exit ${code}`);
        });
        try {
            await expect(
                runBuilderCommand(['resolve-publish-deps', 'scripts/tests/.tmp-resolve-missing.json']),
            ).rejects.toThrow('exit 1');
        } finally {
            rmSync(tmp, { force: true });
            rmSync(`${tmp}.bak`, { force: true });
        }
    });

    it('reports "no catalog: specifiers to resolve" when the manifest has none', async () => {
        const tmp = resolve(ROOT, 'scripts/tests/.tmp-resolve-empty.json');
        writeFileSync(tmp, JSON.stringify({ dependencies: { commander: '^14.0.0' } }));
        const info = spyOn(console, 'log').mockImplementation(() => {});
        try {
            await runBuilderCommand(['resolve-publish-deps', 'scripts/tests/.tmp-resolve-empty.json']);
            expect(info.mock.calls.flat().join('\n')).toContain('no catalog: specifiers to resolve');
            // No backup should be created when there is nothing to resolve.
            expect(existsSync(`${tmp}.bak`)).toBe(false);
        } finally {
            rmSync(tmp, { force: true });
            rmSync(`${tmp}.bak`, { force: true });
        }
    });
});

describe('runBuilderCommand — restore-publish-deps', () => {
    it('restores the manifest from backup and removes the backup file', async () => {
        const tmp = resolve(ROOT, 'scripts/tests/.tmp-restore-manifest.json');
        const backup = `${tmp}.bak`;
        const original = JSON.stringify({ dependencies: { '@gobing-ai/ts-utils': 'catalog:' } });
        const resolved = JSON.stringify({ dependencies: { '@gobing-ai/ts-utils': '^0.4.56' } });
        writeFileSync(backup, original);
        writeFileSync(tmp, resolved);
        const info = spyOn(console, 'log').mockImplementation(() => {});
        try {
            await runBuilderCommand(['restore-publish-deps', 'scripts/tests/.tmp-restore-manifest.json']);
            expect(readFileSync(tmp, 'utf-8')).toBe(original);
            expect(existsSync(backup)).toBe(false);
            expect(info.mock.calls.flat().join('\n')).toContain('restored from backup');
        } finally {
            rmSync(tmp, { force: true });
            rmSync(backup, { force: true });
        }
    });

    it('warns and does nothing when no backup file exists', async () => {
        const tmp = resolve(ROOT, 'scripts/tests/.tmp-restore-noop.json');
        writeFileSync(tmp, JSON.stringify({ dependencies: { x: '^1.0.0' } }));
        const warn = spyOn(console, 'warn').mockImplementation(() => {});
        try {
            await runBuilderCommand(['restore-publish-deps', 'scripts/tests/.tmp-restore-noop.json']);
            expect(warn.mock.calls.flat().join('\n')).toContain('not found');
            expect(readFileSync(tmp, 'utf-8')).toBe(JSON.stringify({ dependencies: { x: '^1.0.0' } }));
        } finally {
            rmSync(tmp, { force: true });
            rmSync(`${tmp}.bak`, { force: true });
        }
    });
});

describe('findUncitedClaims (sourced-claims scan)', () => {
    // No version is treated as an own release unless a test injects the set, so the exemption can
    // never mask a case by accident of this repo's real git tags.
    const NO_OWN_RELEASES = new Set<string>();

    it('fires on a bare version claim with no anchor, reporting its line', () => {
        // Compound (fires): the line carries the trigger half — a semver token — and neither the
        // anchor half nor a document confidence declaration.
        const findings = findUncitedClaims(
            'f.md',
            '# T\n\nBun is pinned to 1.3.14 here.\n',
            'version',
            NO_OWN_RELEASES,
        );
        expect(findings).toHaveLength(1);
        expect(findings[0]?.line).toBe(3);
    });

    it('does not fire when the trigger half carries each accepted anchor form (residual-proof)', () => {
        // Every line carries all three halves: a semver token, an anchor, and the document
        // declaration. Dropping either half from any one line makes it fire, which is what makes
        // these negatives carry the compound.
        const body = [
            'Confidence: HIGH — checked against the pinned sources above.',
            'Bun is pinned to 1.3.14 (see https://bun.sh/docs/installation).',
            'Biome is pinned to 2.4.16 — docs/04_DESIGN.md:120.',
            'Bun is pinned to 1.3.14 at package.json:42.',
            'Bun is pinned to 1.3.14 at .prototools:1.',
            'The library is pinned to `rulesync@8.28.1`.',
        ].join('\n');
        expect(findUncitedClaims('f.md', body, 'version', NO_OWN_RELEASES)).toHaveLength(0);
    });

    it('does not fire on YAML frontmatter metadata (residual-proof)', () => {
        // The frontmatter carries the trigger half and no anchor half — no citation could satisfy
        // the field the doc contract mandates, so the whole block is masked.
        const body = '---\ndoc: f\nversion: 1.2.3\n---\n\nBody carries no version token.\n';
        expect(findUncitedClaims('f.md', body, 'version', NO_OWN_RELEASES)).toHaveLength(0);
    });

    it('does not fire inside a fenced code block (residual-proof)', () => {
        // A fenced manifest excerpt legitimately carries bare versions: the trigger half is present
        // on the fenced line and it is still exempt, so the negative carries the compound.
        const body = 'Intro.\n\n```json\n{ "yaml": "^2.9.0" }\n```\n';
        expect(findUncitedClaims('f.md', body, 'version', NO_OWN_RELEASES)).toHaveLength(0);
    });

    it('treats only the generated feature task roster as metadata, not authored version claims', () => {
        const body = [
            '## Tasks',
            '<!-- AUTO-GENERATED by spur feature refresh -->',
            '| WBS | Task | Status |',
            '| --- | ---- | ------ |',
            '| 0141 | Fix omp 18.1.19 provenance | done |',
            '<!-- END AUTO-GENERATED -->',
            'omp 18.1.19 writes no receipt.',
        ].join('\n');
        expect(
            findUncitedClaims('docs/features/F_cli-surface.md', body, 'version', NO_OWN_RELEASES).map(
                (finding) => finding.line,
            ),
        ).toEqual([7]);
        expect(
            findUncitedClaims('docs/design/example.md', body, 'version', NO_OWN_RELEASES).map(
                (finding) => finding.line,
            ),
        ).toEqual([5, 7]);
    });

    it('treats a clock time as a non-anchor (baseline negative for the anchor shape)', () => {
        // `10:30` matches a naive word:digits anchor but cites nothing, so the claim still fires.
        const findings = findUncitedClaims('f.md', 'Started at 10:30 with Bun 1.3.14.\n', 'version', NO_OWN_RELEASES);
        expect(findings).toHaveLength(1);
    });

    it("exempts a version that is one of this repo's own releases (disclosed residual)", () => {
        // Own-history: the source is that release's git tag. KNOWN RESIDUAL, disclosed not
        // certified: an *unscoped* external name whose version collides with an own tag is exempt.
        const body = 'Superskill 0.3.26 printed that row.\n';
        expect(findUncitedClaims('f.md', body, 'version', new Set(['0.3.26']))).toHaveLength(0);
    });

    it('still fires when a foreign scoped package carries a coinciding version', () => {
        // Guard on the residual above: both numbers are superskill release tags, but the line names
        // another package, so it is an external claim and must NOT be exempted.
        const release = new Set(['0.3.19', '0.3.21']);
        const body = 'Upgraded `@gobing-ai/ts-ai-runner` from 0.3.19 to 0.3.21.\n';
        expect(findUncitedClaims('f.md', body, 'version', release)).toHaveLength(1);
    });

    it('pairs an unanchored and an anchored API claim (residual-proof)', () => {
        const bare = findUncitedClaims('f.md', 'The hook was deprecated since 1.2.\n', 'api', NO_OWN_RELEASES);
        expect(bare).toHaveLength(1);
        const anchored = 'The hook was deprecated since 1.2 (see https://example.com/rfc).\n';
        // Clean only when both halves hold: the anchor above plus the document declaration below.
        expect(findUncitedClaims('f.md', `Confidence: MEDIUM\n${anchored}`, 'api', NO_OWN_RELEASES)).toHaveLength(0);
    });

    it('fires on an anchored claim when the document declares no confidence (residual-proof)', () => {
        // Everything the anchor check wants is present — a semver token and `package.json:42` — and
        // the line still fires: the declaration half is missing.
        const findings = findUncitedClaims(
            'f.md',
            'Bun is pinned to 1.3.14 at package.json:42.\n',
            'version',
            NO_OWN_RELEASES,
        );
        expect(findings).toHaveLength(1);
        expect(findings[0]?.message).toContain('confidence declaration');
    });

    it('accepts every body declaration form on an anchored claim (residual-proof)', () => {
        // Each body carries the trigger half and an anchor half; the varying half is the
        // declaration, so a regression in any form fails here.
        const claim = 'Bun is pinned to 1.3.14 at package.json:42.';
        const bodies = [
            `Confidence: HIGH\n${claim}`,
            `**Confidence:** MEDIUM\n${claim}`,
            `Confidence level: LOW\n${claim}`,
            `### Confidence\n\nHIGH — checked against .prototools:1.\n${claim}`,
        ];
        for (const body of bodies) {
            expect(findUncitedClaims('f.md', body, 'version', NO_OWN_RELEASES)).toHaveLength(0);
        }
    });

    it('accepts a frontmatter confidence field on an anchored claim (residual-proof)', () => {
        // The CLI-managed corpus declares its level as a field (`spur feature update --field
        // confidence`), because the section writer cannot carry a hand-written prose line — so the
        // field form must satisfy the same compound as prose.
        const body = [
            '---',
            'doc: F',
            'confidence: MEDIUM',
            '---',
            '',
            'Bun is pinned to 1.3.14 at package.json:42.',
        ].join('\n');
        expect(findUncitedClaims('f.md', body, 'version', NO_OWN_RELEASES)).toHaveLength(0);
    });

    it('rejects a level token that only starts with a level word (residual-proof)', () => {
        // `HIGHWAY` / `MEDIUM-rare` sit exactly where a declaration belongs and the line is
        // otherwise fully sourced, so each must still fire: the whole-word guard's compound.
        const claim = 'Bun is pinned to 1.3.14 at package.json:42.';
        for (const bogus of ['Confidence: HIGHWAY', 'Confidence: MEDIUM-rare']) {
            expect(findUncitedClaims('f.md', `${bogus}\n${claim}`, 'version', NO_OWN_RELEASES)).toHaveLength(1);
        }
    });

    it('does not fire on a declaration with no claim in the document (baseline negative)', () => {
        // Bare half only: no claim token anywhere, so this locks the baseline and certifies nothing
        // about the declaration half.
        const body = 'Confidence: HIGH\n\nThis section carries no version token at all.\n';
        expect(findUncitedClaims('f.md', body, 'version', NO_OWN_RELEASES)).toHaveLength(0);
    });

    it('masks frontmatter and fence interiors only', () => {
        const lines = ['---', 'version: 1.0.0', '---', 'body line', '```', 'code line', '```', 'tail line'];
        expect(claimScanMask(lines)).toEqual([true, true, true, false, true, true, true, false]);
    });

    it('reports OK through checkSourcedClaims when the named documents are clean', () => {
        const log = spyOn(console, 'log').mockImplementation(() => {});
        try {
            checkSourcedClaims('version', ['docs/00_ADR.md']);
            expect(log.mock.calls.flat().join('\n')).toContain('OK: no uncited version claims');
        } finally {
            log.mockRestore();
        }
    });

    it('reads this repo release versions from its own tags as a set', () => {
        expect(releaseVersions()).toBeInstanceOf(Set);
    });
});
