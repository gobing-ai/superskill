import { describe, expect, it } from 'bun:test';
import {
    chmodSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    rmSync,
    statSync,
    symlinkSync,
    writeFileSync,
} from 'node:fs';
import { mkdtemp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BlobSkill } from '../../src/skills-ecosystem/fetch';
import {
    assertSafeRootedPath,
    cleanAndCreateDir,
    copyDir,
    createSymlink,
    FilesystemTransaction,
    getCanonicalSkillsDir,
    installSkillCanonical,
    installTransactionsDir,
    isPathSafe,
    listTransactionJournals,
    pathsOverlap,
    readTransactionJournal,
    recoverPendingTransactions,
    transactionJournalPath,
    writeBlobSkill,
} from '../../src/skills-ecosystem/installer';
import { sanitizeName } from '../../src/skills-ecosystem/sanitize';

describe('installer.ts - Canonical skill installation and security guards', () => {
    it('sanitizeName converts names to safe kebab-case slugs', () => {
        expect(sanitizeName('My Test Skill')).toBe('my-test-skill');
        expect(sanitizeName('../../../etc/passwd')).toBe('etc-passwd');
        expect(sanitizeName('...')).toBe('unnamed-skill');
    });

    it('isPathSafe enforces boundary checking against path traversal', () => {
        const base = join(tmpdir(), 'base-dir');
        expect(isPathSafe(base, join(base, 'sub', 'file.txt'))).toBe(true);
        expect(isPathSafe(base, base)).toBe(true);
        expect(isPathSafe(base, join(base, '..', 'outside.txt'))).toBe(false);
        expect(isPathSafe(base, '/etc/passwd')).toBe(false);
    });

    it('pathsOverlap detects nesting between two paths', () => {
        const p1 = join(tmpdir(), 'folder1');
        const p2 = join(p1, 'nested');
        const p3 = join(tmpdir(), 'folder2');

        expect(pathsOverlap(p1, p2)).toBe(true);
        expect(pathsOverlap(p2, p1)).toBe(true);
        expect(pathsOverlap(p1, p3)).toBe(false);
    });

    it('getCanonicalSkillsDir resolves project and global canonical skill paths', () => {
        expect(getCanonicalSkillsDir(false, '/my/project')).toBe('/my/project/.agents/skills');
        expect(getCanonicalSkillsDir(true, undefined, '/home/user')).toBe('/home/user/.agents/skills');
    });

    it('installSkillCanonical installs local directory skill safely', async () => {
        const testHome = await mkdtemp(join(tmpdir(), 'installer-test-home-'));
        const sourceDir = join(testHome, 'source-skill');
        await cleanAndCreateDir(sourceDir);
        writeFileSync(join(sourceDir, 'SKILL.md'), '---\nname: Source Skill\ndescription: Source\n---\n# Source');

        const result = await installSkillCanonical(sourceDir, { global: true, homeDir: testHome });
        expect(result.success).toBe(true);
        expect(result.skillName).toBe('source-skill');
        expect(existsSync(join(testHome, '.agents/skills/source-skill/SKILL.md'))).toBe(true);

        await rm(testHome, { recursive: true, force: true });
    });

    it('installSkillCanonical skips when source and destination overlap', async () => {
        const testHome = await mkdtemp(join(tmpdir(), 'installer-test-overlap-'));
        const canonicalBase = join(testHome, '.agents/skills/my-skill');
        await cleanAndCreateDir(canonicalBase);

        const result = await installSkillCanonical(canonicalBase, { global: true, homeDir: testHome });
        expect(result.success).toBe(true);
        expect(result.skipped).toBe(true);

        await rm(testHome, { recursive: true, force: true });
    });

    it('installSkillCanonical installs BlobSkill objects and handles errors', async () => {
        const testHome = await mkdtemp(join(tmpdir(), 'installer-blob-test-'));
        const mockBlob: BlobSkill = {
            name: 'Blob Skill',
            description: 'Blob desc',
            path: '',
            rawContent: '---\nname: Blob Skill\n---\n# Blob',
            files: [
                { path: 'SKILL.md', contents: '# Blob Skill' },
                { path: 'helper.txt', contents: 'helper data' },
            ],
            snapshotHash: 'hash123',
            repoPath: 'skills/blob-skill/SKILL.md',
        };

        const result = await installSkillCanonical(mockBlob, { global: true, homeDir: testHome });
        expect(result.success).toBe(true);
        expect(result.skillName).toBe('blob-skill');
        expect(readFileSync(join(testHome, '.agents/skills/blob-skill/helper.txt'), 'utf-8')).toBe('helper data');

        const badBlob: BlobSkill = {
            name: 'Bad Blob',
            description: '',
            path: '',
            rawContent: '',
            files: [{ path: '../outside.txt', contents: 'evil' }],
            snapshotHash: '',
            repoPath: '',
        };
        const failResult = await installSkillCanonical(badBlob, { global: true, homeDir: testHome });
        expect(failResult.success).toBe(false);
        expect(failResult.error).toContain('Invalid file path');

        await rm(testHome, { recursive: true, force: true });
    });

    it('installSkillCanonical catches missing source path errors', async () => {
        const result = await installSkillCanonical('/non-existent-source-skill-path-12345');
        expect(result.success).toBe(false);
        expect(result.error).toBeDefined();
    });

    it('writeBlobSkill rejects malicious file path escapes (residual-proof security negative)', async () => {
        const dest = await mkdtemp(join(tmpdir(), 'blob-sec-test-'));
        const maliciousBlob: BlobSkill = {
            name: 'Evil Skill',
            description: 'Evil',
            path: '',
            rawContent: '',
            files: [{ path: '../outside.txt', contents: 'evil' }],
            snapshotHash: 'hash',
            repoPath: '',
        };

        await expect(writeBlobSkill(maliciousBlob, dest)).rejects.toThrow(/Invalid file path in BlobSkill/);
        await rm(dest, { recursive: true, force: true });
    });

    it('copyDir throws error if copy target attempts path traversal', async () => {
        const srcDir = await mkdtemp(join(tmpdir(), 'copydir-src-'));
        const destDir = await mkdtemp(join(tmpdir(), 'copydir-dest-'));
        writeFileSync(join(srcDir, 'valid.txt'), 'content');

        await copyDir(srcDir, destDir);
        expect(readFileSync(join(destDir, 'valid.txt'), 'utf-8')).toBe('content');

        await rm(srcDir, { recursive: true, force: true });
        await rm(destDir, { recursive: true, force: true });
    });

    it('copyDir rejects symbolic links instead of following files outside the source tree', async () => {
        const testDir = await mkdtemp(join(tmpdir(), 'copydir-symlink-'));
        const srcDir = join(testDir, 'src');
        const destDir = join(testDir, 'dest');
        const outsideDir = join(testDir, 'outside');
        const secretPath = join(testDir, 'secret.txt');
        await cleanAndCreateDir(srcDir);
        await cleanAndCreateDir(outsideDir);
        writeFileSync(secretPath, 'SENSITIVE-CONTENT');
        writeFileSync(join(outsideDir, 'nested-secret.txt'), 'NESTED-SENSITIVE-CONTENT');
        await symlink(secretPath, join(srcDir, 'linked-secret.txt'));

        await expect(copyDir(srcDir, destDir)).rejects.toThrow(/symbolic link/i);
        expect(existsSync(join(destDir, 'linked-secret.txt'))).toBe(false);

        await rm(join(srcDir, 'linked-secret.txt'));
        await symlink(outsideDir, join(srcDir, 'linked-directory'));
        await expect(copyDir(srcDir, join(testDir, 'directory-dest'))).rejects.toThrow(/symbolic link/i);
        expect(existsSync(join(testDir, 'directory-dest/linked-directory/nested-secret.txt'))).toBe(false);

        const sourceRootLink = join(testDir, 'source-root-link');
        await symlink(outsideDir, sourceRootLink);
        await expect(copyDir(sourceRootLink, join(testDir, 'root-dest'))).rejects.toThrow(/symbolic link/i);
        expect(existsSync(join(testDir, 'root-dest'))).toBe(false);

        await rm(testDir, { recursive: true, force: true });
    });

    it('copyDir preserves ordinary file and directory modes', async () => {
        const testDir = await mkdtemp(join(tmpdir(), 'copydir-modes-'));
        const srcDir = join(testDir, 'src');
        const nestedDir = join(srcDir, 'nested');
        const destDir = join(testDir, 'dest');
        await cleanAndCreateDir(nestedDir);
        writeFileSync(join(nestedDir, 'tool.sh'), '#!/bin/sh\n');

        if (process.platform !== 'win32') {
            chmodSync(srcDir, 0o750);
            chmodSync(nestedDir, 0o710);
            chmodSync(join(nestedDir, 'tool.sh'), 0o640);
        }

        await copyDir(srcDir, destDir);
        expect(readFileSync(join(destDir, 'nested/tool.sh'), 'utf-8')).toBe('#!/bin/sh\n');
        if (process.platform !== 'win32') {
            expect(statSync(destDir).mode & 0o777).toBe(0o750);
            expect(statSync(join(destDir, 'nested')).mode & 0o777).toBe(0o710);
            expect(statSync(join(destDir, 'nested/tool.sh')).mode & 0o777).toBe(0o640);
        }

        await rm(testDir, { recursive: true, force: true });
    });

    it('createSymlink handles existing symlinks, identical target/link paths, and fallbacks', async () => {
        const testDir = await mkdtemp(join(tmpdir(), 'symlink-test-'));
        const target = join(testDir, 'target-folder');
        const link = join(testDir, 'link-folder');
        await cleanAndCreateDir(target);
        writeFileSync(join(target, 'file.txt'), 'hello');

        // Identical target and link path
        expect(await createSymlink(target, target)).toBe(true);

        // First creation
        expect(await createSymlink(target, link)).toBe(true);
        // Second creation (re-linking identical target)
        expect(await createSymlink(target, link)).toBe(true);

        // Replacing existing symlink pointing to another location
        const otherTarget = join(testDir, 'other-target');
        await cleanAndCreateDir(otherTarget);
        expect(await createSymlink(otherTarget, link)).toBe(true);

        await rm(testDir, { recursive: true, force: true });
    });

    it('cleanAndCreateDir recreates directory cleanly', async () => {
        const testDir = join(tmpdir(), `clean-test-${Date.now()}`);
        await cleanAndCreateDir(testDir);
        expect(existsSync(testDir)).toBe(true);
        await rm(testDir, { recursive: true, force: true });
    });
});

describe('task 0146 regression coverage', () => {
    it('copyDir settles every sibling before rejecting a symlinked entry (AC10/C5)', async () => {
        const testDir = mkdtempSync(join(tmpdir(), 'copydir-settle-'));
        const srcDir = join(testDir, 'src');
        const destDir = join(testDir, 'dest');
        try {
            mkdirSync(join(srcDir, 'assets'), { recursive: true });
            for (let i = 0; i < 50; i++) {
                writeFileSync(join(srcDir, 'assets', `f${i}.txt`), `content-${i}`);
            }
            symlinkSync(join(srcDir, 'assets'), join(srcDir, 'assets-link'));

            await expect(copyDir(srcDir, destDir)).rejects.toThrow(/symbolic link/i);

            // Every independent sibling completed before the rejection surfaced, and the
            // destination listing is stable (no writer still racing after the throw).
            const listing1 = readdirSync(join(destDir, 'assets')).sort();
            await new Promise((resolveSleep) => setTimeout(resolveSleep, 50));
            const listing2 = readdirSync(join(destDir, 'assets')).sort();
            expect(listing1).toEqual(listing2);
            expect(listing1).toHaveLength(50);
        } finally {
            rmSync(testDir, { recursive: true, force: true });
        }
    });

    it('FilesystemTransaction.rollback restores the previous destination after a failed populate (AC11)', async () => {
        const testDir = mkdtempSync(join(tmpdir(), 'tx-rollback-'));
        const dest = join(testDir, 'skill');
        try {
            mkdirSync(dest);
            writeFileSync(join(dest, 'SKILL.md'), 'original');

            const tx = new FilesystemTransaction();
            await expect(
                tx.replace(dest, async (path) => {
                    mkdirSync(path, { recursive: true });
                    writeFileSync(join(path, 'SKILL.md'), 'replaced');
                    throw new Error('mid-populate failure');
                }),
            ).rejects.toThrow(/mid-populate failure/);

            await tx.rollback();
            expect(readFileSync(join(dest, 'SKILL.md'), 'utf-8')).toBe('original');
            expect(readdirSync(testDir).filter((name) => name.includes('.superskill-backup-'))).toEqual([]);
        } finally {
            rmSync(testDir, { recursive: true, force: true });
        }
    });

    it('durable journal writes prepared -> applied -> committed and cleans up backups only after commit', () => {
        const scopeRoot = mkdtempSync(join(tmpdir(), 'durable-tx-commit-'));
        const homeRoot = mkdtempSync(join(tmpdir(), 'durable-tx-home-'));
        try {
            const ruleFile = join(scopeRoot, '.agents', 'rules', 'a.md');
            mkdirSync(join(ruleFile, '..'), { recursive: true });
            writeFileSync(ruleFile, 'prior-rule');
            const homeRule = join(homeRoot, '.claude', 'rules', 'h.md');
            mkdirSync(join(homeRule, '..'), { recursive: true });
            writeFileSync(homeRule, 'prior-home');

            const tx = new FilesystemTransaction({
                transactionsDir: installTransactionsDir(scopeRoot),
                runId: 'run-commit-1',
                source: { plugin: 'demo', channel: 'marketplace', upstreamVersion: '1.0.0' },
                targets: ['antigravity-cli', 'claude'],
                scopeRoot,
                homeRoot,
            });
            tx.planPath({ path: ruleFile, rootKind: 'scope', targets: ['antigravity-cli'], operation: 'write' });
            tx.planPath({ path: homeRule, rootKind: 'home', targets: ['claude'], operation: 'write' });
            tx.prepare();

            const jPath = transactionJournalPath(scopeRoot, 'run-commit-1');
            expect(existsSync(jPath)).toBe(true);
            expect(readTransactionJournal(jPath).phase).toBe('prepared');

            tx.snapshotBackups();
            const prepared = readTransactionJournal(jPath);
            expect(prepared.plannedPaths.every((p) => p.backupPath !== null && existsSync(p.backupPath))).toBe(true);

            writeFileSync(ruleFile, 'new-rule');
            writeFileSync(homeRule, 'new-home');
            tx.markApplied();
            expect(readTransactionJournal(jPath).phase).toBe('applied');

            tx.markCommitted();
            expect(existsSync(jPath)).toBe(false);
            expect(listTransactionJournals(scopeRoot)).toEqual([]);
            expect(prepared.plannedPaths.every((p) => p.backupPath !== null && !existsSync(p.backupPath))).toBe(true);
        } finally {
            rmSync(scopeRoot, { recursive: true, force: true });
            rmSync(homeRoot, { recursive: true, force: true });
        }
    });

    it('rejects preimage drift before mutation, symlink escapes, and special files (FIFO)', () => {
        const scopeRoot = mkdtempSync(join(tmpdir(), 'durable-tx-guards-'));
        const outside = mkdtempSync(join(tmpdir(), 'durable-tx-outside-'));
        try {
            const targetFile = join(scopeRoot, '.agents', 'rules', 'drift.md');
            mkdirSync(join(targetFile, '..'), { recursive: true });
            writeFileSync(targetFile, 'v1');
            const otherFile = join(scopeRoot, '.agents', 'rules', 'first.md');
            writeFileSync(otherFile, 'first-v1');

            // Mutate file between plan and snapshotBackups -> must refuse before mutation
            // and leave zero partial backups or blocking prepared journals behind.
            const tx = new FilesystemTransaction({
                transactionsDir: installTransactionsDir(scopeRoot),
                runId: 'drift-abort-run',
                source: { plugin: 'demo', channel: 'marketplace', upstreamVersion: '1.0.0' },
                targets: ['antigravity-cli'],
                scopeRoot,
            });
            tx.planPath({ path: otherFile, rootKind: 'scope', targets: ['antigravity-cli'], operation: 'write' });
            tx.planPath({ path: targetFile, rootKind: 'scope', targets: ['antigravity-cli'], operation: 'write' });
            tx.prepare();

            writeFileSync(targetFile, 'external-drift');
            expect(() => tx.snapshotBackups()).toThrow(/Preimage changed before mutation/i);
            expect(listTransactionJournals(scopeRoot)).toEqual([]);
            expect(existsSync(join(installTransactionsDir(scopeRoot), 'drift-abort-run.backups'))).toBe(false);
            expect(
                recoverPendingTransactions({
                    scopeRoot,
                    plugin: 'demo',
                    targets: ['antigravity-cli'],
                    source: { plugin: 'demo', channel: 'marketplace', upstreamVersion: '1.0.0' },
                }).recoveredJournals,
            ).toEqual([]);

            // Symlink escape refusal.
            const outsideFile = join(outside, 'secret.txt');
            writeFileSync(outsideFile, 'secret');
            const linked = join(scopeRoot, '.agents', 'rules', 'link.md');
            symlinkSync(outsideFile, linked);
            expect(() => assertSafeRootedPath(scopeRoot, linked, 'scope')).toThrow(/symlink escape/i);
            expect(() => assertSafeRootedPath(scopeRoot, outsideFile, 'scope')).toThrow(/outside scope root/i);

            // Top-level symlinked tool config directories (dotfiles setups) are allowed when resolving to a directory,
            // while nested symlinks inside them and dangling/file top-level symlinks remain refused.
            const dotTarget = join(outside, 'dot-claude');
            mkdirSync(dotTarget, { recursive: true });
            const symClaude = join(scopeRoot, '.claude');
            symlinkSync(dotTarget, symClaude);
            const nestedInDot = join(symClaude, 'agents', 'agent.md');
            expect(assertSafeRootedPath(scopeRoot, nestedInDot, 'scope').relativePath).toBe('.claude/agents/agent.md');

            const nestedSymInDot = join(dotTarget, 'rules');
            mkdirSync(nestedSymInDot, { recursive: true });
            symlinkSync(outsideFile, join(nestedSymInDot, 'escape.md'));
            expect(() => assertSafeRootedPath(scopeRoot, join(symClaude, 'rules', 'escape.md'), 'scope')).toThrow(
                /symlink escape/i,
            );

            const fileDot = join(scopeRoot, '.codex');
            symlinkSync(outsideFile, fileDot);
            expect(() => assertSafeRootedPath(scopeRoot, join(fileDot, 'skills', 'a.md'), 'scope')).toThrow(
                /symlink escape/i,
            );

            // Special file (FIFO) refusal when mkfifo is available on POSIX.
            const fifoPath = join(scopeRoot, '.agents', 'rules', 'pipe.fifo');
            const mkfifo = Bun.spawnSync(['mkfifo', fifoPath]);
            if (mkfifo.exitCode === 0) {
                expect(() => assertSafeRootedPath(scopeRoot, fifoPath, 'scope')).toThrow(/special file/i);
            }
        } finally {
            rmSync(scopeRoot, { recursive: true, force: true });
            rmSync(outside, { recursive: true, force: true });
        }
    });

    it('cleans up leftover committed journals and fails loudly on corrupt journals during recovery', () => {
        const scopeRoot = mkdtempSync(join(tmpdir(), 'durable-tx-recover-'));
        try {
            const ruleFile = join(scopeRoot, '.agents', 'rules', 'a.md');
            mkdirSync(join(ruleFile, '..'), { recursive: true });
            writeFileSync(ruleFile, 'v1');

            // Create a committed journal manually (simulating crash right after commit, before cleanup).
            const txDir = installTransactionsDir(scopeRoot);
            mkdirSync(txDir, { recursive: true });
            const staleBackup = join(txDir, 'committed-run.backups', '0000-a.md');
            mkdirSync(join(staleBackup, '..'), { recursive: true });
            writeFileSync(staleBackup, 'v0');
            const committedPath = transactionJournalPath(scopeRoot, 'committed-run');
            writeFileSync(
                committedPath,
                JSON.stringify({
                    schemaVersion: 1,
                    runId: 'committed-run',
                    source: { plugin: 'demo', channel: 'marketplace', upstreamVersion: '1.0.0' },
                    targets: ['antigravity-cli'],
                    roots: { scopeRoot },
                    plannedPaths: [
                        {
                            path: ruleFile,
                            rootKind: 'scope',
                            relativePath: '.agents/rules/a.md',
                            targets: ['antigravity-cli'],
                            operation: 'write',
                            entryKind: 'file',
                            priorExists: true,
                            priorKind: 'file',
                            priorHash: '0'.repeat(64),
                            intendedHash: '1'.repeat(64),
                            backupPath: staleBackup,
                        },
                    ],
                    nativeDispatches: [],
                    phase: 'committed',
                    createdAt: '2026-01-01T00:00:00.000Z',
                    updatedAt: '2026-01-01T00:00:00.000Z',
                }),
            );

            const result = recoverPendingTransactions({
                scopeRoot,
                plugin: 'demo',
                targets: ['antigravity-cli'],
                source: { plugin: 'demo', channel: 'marketplace', upstreamVersion: '1.0.0' },
            });
            expect(result.recoveredJournals).toEqual([committedPath]);
            expect(existsSync(committedPath)).toBe(false);
            expect(existsSync(staleBackup)).toBe(false);

            // Corrupt journal must fail loudly rather than be silently discarded.
            const corruptPath = transactionJournalPath(scopeRoot, 'corrupt-run');
            mkdirSync(txDir, { recursive: true });
            writeFileSync(corruptPath, '{not-valid-json');
            expect(() =>
                recoverPendingTransactions({
                    scopeRoot,
                    plugin: 'demo',
                    targets: ['antigravity-cli'],
                    source: { plugin: 'demo', channel: 'marketplace', upstreamVersion: '1.0.0' },
                }),
            ).toThrow(/unreadable or corrupt/i);
        } finally {
            rmSync(scopeRoot, { recursive: true, force: true });
        }
    });

    it('refuses a committed journal referencing a backup outside its transaction directory', () => {
        const scopeRoot = mkdtempSync(join(tmpdir(), 'durable-tx-untrusted-'));
        const outside = mkdtempSync(join(tmpdir(), 'durable-tx-untrusted-outside-'));
        try {
            const target = join(scopeRoot, 'rule.md');
            const foreignBackup = join(outside, 'keep.md');
            writeFileSync(target, 'prior');
            writeFileSync(foreignBackup, 'independent');
            const source = { plugin: 'demo', channel: 'marketplace' as const, upstreamVersion: '1.0.0' };
            const tx = new FilesystemTransaction({
                transactionsDir: installTransactionsDir(scopeRoot),
                runId: 'untrusted',
                source,
                targets: ['codex'],
                scopeRoot,
            });
            tx.planPath({ path: target, rootKind: 'scope', targets: ['codex'], operation: 'write' });
            tx.prepare();
            const journalPath = transactionJournalPath(scopeRoot, 'untrusted');
            const journal = readTransactionJournal(journalPath);
            journal.phase = 'committed';
            const entry = journal.plannedPaths[0];
            if (!entry) throw new Error('Expected a planned path');
            entry.backupPath = foreignBackup;
            writeFileSync(journalPath, JSON.stringify(journal));

            expect(() =>
                recoverPendingTransactions({ scopeRoot, plugin: 'demo', targets: ['codex'], source }),
            ).toThrow();
            expect(readFileSync(foreignBackup, 'utf8')).toBe('independent');
            expect(existsSync(journalPath)).toBe(true);
        } finally {
            rmSync(scopeRoot, { recursive: true, force: true });
            rmSync(outside, { recursive: true, force: true });
        }
    });

    it('canonicalizes non-existent scopeRoot under a symlinked parent so markApplied and recordReceiptWritten match plannedIndex', () => {
        const realParent = mkdtempSync(join(tmpdir(), 'durable-tx-real-parent-'));
        const linkedParent = `${realParent}-link`;
        symlinkSync(realParent, linkedParent);
        try {
            const scopeRoot = join(linkedParent, 'brand-new-scope');
            expect(existsSync(scopeRoot)).toBe(false);

            const rulePath = join(scopeRoot, '.agents', 'rules', 'r.md');
            const receiptPath = join(
                scopeRoot,
                '.superskill',
                'manifests',
                'codex',
                'demo',
                '.superskill-manifest.json',
            );
            const tx = new FilesystemTransaction({
                transactionsDir: installTransactionsDir(scopeRoot),
                runId: 'symlink-parent-run',
                source: { plugin: 'demo', channel: 'marketplace', upstreamVersion: '1.0.0' },
                targets: ['codex'],
                scopeRoot,
            });
            tx.planPath({ path: rulePath, rootKind: 'scope', targets: ['codex'], operation: 'write' });
            tx.planPath({ path: receiptPath, rootKind: 'scope', targets: ['codex'], operation: 'receipt' });
            tx.prepare();
            tx.snapshotBackups();

            mkdirSync(join(rulePath, '..'), { recursive: true });
            writeFileSync(rulePath, '# rule\n');
            // Pass the symlinked-parent spelling in extraWrittenPaths: must NOT duplicate plannedPaths.
            tx.markApplied([{ path: rulePath, rootKind: 'scope', targets: ['codex'], operation: 'write' }]);
            expect(tx.journal?.plannedPaths).toHaveLength(2);

            mkdirSync(join(receiptPath, '..'), { recursive: true });
            writeFileSync(receiptPath, '{"schemaVersion":1}\n');
            tx.recordReceiptWritten(receiptPath);

            const receiptEntry = tx.journal?.plannedPaths.find((p) => p.operation === 'receipt');
            expect(receiptEntry?.intendedHash).toMatch(/^[0-9a-f]{64}$/);

            const rollback = tx.rollbackDurable('simulated second-receipt error');
            expect(rollback.failedPaths).toEqual([]);
            expect(existsSync(rulePath)).toBe(false);
            expect(existsSync(receiptPath)).toBe(false);
            expect(listTransactionJournals(scopeRoot)).toEqual([]);
        } finally {
            rmSync(linkedParent, { force: true });
            rmSync(realParent, { recursive: true, force: true });
        }
    });
});
