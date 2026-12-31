import { afterEach, describe, expect, it } from 'bun:test';
import {
    chmodSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    rmSync,
    statSync,
    writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import {
    filterFrontmatter,
    planSkillWrites,
    runSkillWriter,
    type SkillWriterFeature,
    splitFrontmatter,
} from '../src/skill-writer';
import type { Target } from '../src/targets';

/**
 * Native skill writer (task 0193). The golden fixture was recorded from rulesync 8.29.0 before
 * the dependency was removed; the writer must produce the same paths and bytes for every target
 * and scope. One intentional difference: an executable file keeps its exec bit (rulesync wrote
 * 0644 everywhere); bytes are identical.
 */

interface GoldenFile {
    relPath: string;
    mode: string;
    base64: string;
}
interface GoldenScenario {
    targets: Target[];
    features: SkillWriterFeature[];
    global: boolean;
    files: GoldenFile[];
}
const golden = JSON.parse(readFileSync(join(import.meta.dir, 'fixtures', 'skill-writer-golden.json'), 'utf-8')) as {
    scenarios: Record<string, GoldenScenario>;
};

const temps: string[] = [];
afterEach(() => {
    for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** Stage the golden fixture input (same bytes the recorder fed to rulesync 8.29.0). */
function stageInput(directory = '.superskill-stage'): string {
    const root = mkdtempSync(join(tmpdir(), 'skill-writer-'));
    temps.push(root);
    const staged = join(root, 'in', directory);
    mkdirSync(join(staged, 'skills', 'demo-skill', 'references'), { recursive: true });
    mkdirSync(join(staged, 'skills', 'demo-skill', 'assets'), { recursive: true });
    mkdirSync(join(staged, 'skills', 'demo-skill', 'scripts'), { recursive: true });
    mkdirSync(join(staged, 'skills', 'demo-plain'), { recursive: true });
    mkdirSync(join(staged, 'commands'), { recursive: true });
    writeFileSync(
        join(staged, 'skills', 'demo-skill', 'SKILL.md'),
        [
            '---',
            'name: demo-skill',
            'description: "Demo: quoted \\"description\\" with: colon"',
            'license: MIT',
            'metadata:',
            '  owner: demo',
            '  tags:',
            '    - a',
            '    - b',
            'disable-model-invocation: true',
            'allowed-tools: Bash Read',
            'version: 1.2.3',
            'x-extra: drop-me',
            '---',
            '# Demo skill',
            '',
            'Body text.',
            '',
        ].join('\n'),
    );
    writeFileSync(join(staged, 'skills', 'demo-skill', 'references', 'notes.md'), '# notes\n\nNested reference.\n');
    const binary = Buffer.alloc(512);
    for (let i = 0; i < binary.length; i++) binary[i] = i % 256;
    writeFileSync(join(staged, 'skills', 'demo-skill', 'assets', 'logo.bin'), binary);
    writeFileSync(join(staged, 'skills', 'demo-skill', 'scripts', 'run.sh'), '#!/bin/sh\necho hi\n');
    chmodSync(join(staged, 'skills', 'demo-skill', 'scripts', 'run.sh'), 0o755);
    writeFileSync(
        join(staged, 'skills', 'demo-plain', 'SKILL.md'),
        ['---', 'name: demo-plain', 'description: plain description without quotes', '---', '# plain', ''].join('\n'),
    );
    writeFileSync(
        join(staged, 'commands', 'demo-cmd.md'),
        [
            '---',
            'description: Run the demo command',
            'name: demo-cmd',
            'allowed-tools: Bash',
            'disable-model-invocation: true',
            'argument-hint: <x>',
            '---',
            '# cmd body',
            '',
        ].join('\n'),
    );
    return join(root, 'in');
}

function walkFiles(dir: string, base = dir, acc: string[] = []): string[] {
    if (!existsSync(dir)) return acc;
    for (const entry of readdirSync(dir).sort()) {
        const full = join(dir, entry);
        const st = statSync(full);
        if (st.isDirectory()) walkFiles(full, base, acc);
        else if (st.isFile()) acc.push(relative(base, full).split(sep).join('/'));
    }
    return acc;
}

describe('skill-writer — golden parity (AC1)', () => {
    for (const [name, scenario] of Object.entries(golden.scenarios)) {
        it(`matches rulesync 8.29.0 output for ${name}`, async () => {
            const inputRoot = stageInput();
            const outRoot = mkdtempSync(join(tmpdir(), `skill-writer-out-${name.replace(':', '-')}-`));
            temps.push(outRoot);
            const result = await runSkillWriter(scenario.targets, scenario.features, inputRoot, {
                global: scenario.global,
                root: outRoot,
            });

            const wrote = walkFiles(outRoot);
            const expectedPaths = scenario.files.map((f) => f.relPath).sort();
            expect(wrote).toEqual(expectedPaths);
            const sourceBinary = Buffer.alloc(512);
            for (let i = 0; i < sourceBinary.length; i++) sourceBinary[i] = i % 256;
            for (const file of scenario.files) {
                const bytes = readFileSync(join(outRoot, ...file.relPath.split('/')));
                if (file.relPath.endsWith('assets/logo.bin')) {
                    // Intended difference 1: rulesync 8.29.0 read/wrote non-UTF-8 bytes as UTF-8 and
                    // corrupted the binary (see the golden fixture); the writer copies it verbatim.
                    expect(bytes.equals(sourceBinary), `${name} ${file.relPath}`).toBe(true);
                } else {
                    expect(bytes.toString('base64'), `${name} ${file.relPath}`).toBe(file.base64);
                }
            }
            // Intended difference 2: the executable bit is preserved (rulesync wrote 0644).
            const runShRel = scenario.files.find((f) => f.relPath.endsWith('run.sh'))?.relPath;
            expect(runShRel).toBeDefined();
            const runSh = join(outRoot, ...(runShRel ?? '').split('/'));
            expect(statSync(runSh).mode & 0o111).toBeTruthy();
            expect(result.skillsPaths.length + result.commandsPaths.length).toBe(walkFiles(outRoot).length);
            // A skill counts once per target, however many nested directories it carries.
            expect(result.skillsCount).toBe(2 * scenario.targets.length);
        });
    }
});

describe('skill-writer — plan equals write (AC2)', () => {
    it('reads the legacy layout only when the current staging tree is absent', () => {
        const input = stageInput('.rulesync');
        const plan = () => planSkillWrites(['codex'], ['skills'], input, { global: false });
        expect(plan().files.length).toBeGreaterThan(0);
        mkdirSync(join(input, '.superskill-stage'));
        expect(plan().files).toEqual([]);
    });

    it('dry-run leaves the root untouched and its plan equals the real write for every target and scope', async () => {
        for (const scope of [false, true]) {
            for (const targets of [
                ['codex'],
                ['pi'],
                ['opencode'],
                ['antigravity-cli'],
                ['antigravity-ide'],
            ] as Target[][]) {
                const features: SkillWriterFeature[] = targets[0] === 'opencode' ? ['skills', 'commands'] : ['skills'];
                const inputRoot = stageInput();
                const rootDir = mkdtempSync(join(tmpdir(), 'skill-writer-out-'));
                temps.push(rootDir);
                const outRoot = join(rootDir, 'root');
                const dryRun = await runSkillWriter(targets, features, inputRoot, {
                    global: scope,
                    root: outRoot,
                    dryRun: true,
                });
                expect(existsSync(outRoot)).toBe(false);

                const plan = planSkillWrites(targets, features, inputRoot, {
                    global: scope,
                    root: outRoot,
                });
                const real = await runSkillWriter(targets, features, inputRoot, {
                    global: scope,
                    root: outRoot,
                });
                const written = walkFiles(outRoot);
                expect(written).toEqual(plan.files.map((f) => f.relPath).sort());
                expect([...dryRun.skillsPaths].sort()).toEqual([...real.skillsPaths].sort());
                expect([...dryRun.commandsPaths].sort()).toEqual([...real.commandsPaths].sort());
                expect(dryRun.skillsCount).toBe(real.skillsCount);
                expect(dryRun.commandsCount).toBe(real.commandsCount);
                for (const file of plan.files) {
                    expect(readFileSync(file.path).equals(file.bytes), file.relPath).toBe(true);
                }
            }
        }
    });

    it('writes nothing when the staged input has no skills or commands', async () => {
        const empty = mkdtempSync(join(tmpdir(), 'skill-writer-empty-'));
        temps.push(empty);
        const root = mkdtempSync(join(tmpdir(), 'skill-writer-empty-out-'));
        temps.push(root);
        const result = await runSkillWriter(['codex'], ['skills'], join(empty, 'none'), {
            global: false,
            root: join(root, 'out'),
        });
        expect(result.skillsCount).toBe(0);
        expect(existsSync(join(root, 'out'))).toBe(false);
    });
});

describe('skill-writer — helpers', () => {
    it('splitFrontmatter handles crlf and no-frontmatter content', () => {
        expect(splitFrontmatter('---\nname: a\n---\nbody\n')).toEqual({ head: 'name: a\n', rest: 'body\n' });
        expect(splitFrontmatter('---\r\nname: a\r\n---\r\nbody')).toEqual({ head: 'name: a\r\n', rest: 'body' });
        expect(splitFrontmatter('# no frontmatter\n')).toBeNull();
    });

    it('filterFrontmatter restores disable-model-invocation and leaves unparseable content alone', () => {
        const out = filterFrontmatter(
            '---\nname: a\ndescription: d\ndisable-model-invocation: true\n---\nbody\n',
            ['name', 'description'],
            { restoreExplicitOnly: true },
        );
        expect(out?.explicitOnly).toBe(true);
        expect(out?.text).toBe('---\nname: a\ndescription: d\ndisable-model-invocation: true\n---\nbody\n');
        expect(filterFrontmatter('# no frontmatter\n', ['name'])).toBeNull();
    });
});
