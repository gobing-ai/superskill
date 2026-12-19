import { describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { getEnvVars } from '@gobing-ai/superskill-core';

// Path to the committed portable twin (generated from validate_response.ts by build:scripts).
const TWIN = join(
    import.meta.dir,
    '..',
    '..',
    '..',
    '..',
    'plugins',
    'cc',
    'scripts',
    'anti-hallucination',
    'validate_response.mjs',
);

describe('validate_response.mjs portable twin', () => {
    // WHY: the .mjs twin is the cross-agent non-hook enforcement primitive — it must run under bare
    // Node (no Bun, no type:module) on any staged target, since pi/omp/grok/OpenCode have no
    // prevent-stop hook and rely on this path form. Guard that the generated artifact behaves.
    const run = (env: Record<string, string>): { status: number | null; stdout: string; stderr: string } => {
        const r = spawnSync('node', [TWIN], { env: { ...getEnvVars(), ...env }, encoding: 'utf-8' });
        return { status: r.status, stdout: r.stdout, stderr: r.stderr };
    };

    it('exits 1 + reports issues for an uncited external claim', () => {
        const { status, stdout } = run({
            RESPONSE_TEXT: 'The library returns a promise. Version 2.0 added this behavior.',
        });
        expect(status).toBe(1);
        const parsed = JSON.parse(stdout.trim());
        expect(parsed.ok).toBe(false);
        expect(parsed.issues).toContain('source citations for API/library claims');
    });

    it('exits 0 for a clean internal note', () => {
        const { status } = run({ RESPONSE_TEXT: 'Done. Refactored the helper; tests green.' });
        expect(status).toBe(0);
    });

    it('off allows a violating response, shadow keeps basic exit 1, invalid warns on stderr only', () => {
        const violation = 'The library returns a promise. Version 2.0 added this behavior.';
        const off = run({ RESPONSE_TEXT: violation, SUPERSKILL_AH_MODE: 'off' });
        expect(off.status).toBe(0);
        expect(JSON.parse(off.stdout.trim())).toEqual({ ok: true, reason: 'Anti-hallucination disabled' });
        expect(off.stderr).toBe('');

        const basic = run({ RESPONSE_TEXT: violation, SUPERSKILL_AH_MODE: 'basic' });
        const shadow = run({ RESPONSE_TEXT: violation, SUPERSKILL_AH_MODE: 'shadow' });
        expect(shadow.status).toBe(1);
        expect(shadow.stdout).toBe(basic.stdout);
        expect(shadow.stderr).toBe('');

        const invalid = run({ RESPONSE_TEXT: violation, SUPERSKILL_AH_MODE: 'bogus-twin-mode' });
        expect(invalid.status).toBe(1);
        expect(JSON.parse(invalid.stdout.trim()).ok).toBe(false);
        expect(invalid.stderr).toContain('SUPERSKILL_AH_MODE');
        expect(invalid.stderr).not.toContain('bogus-twin-mode');

        for (const mode of ['standard', 'strict']) {
            const strict = run({ RESPONSE_TEXT: violation, SUPERSKILL_AH_MODE: mode });
            expect(strict.status).toBe(1);
            const parsed = JSON.parse(strict.stdout.trim());
            expect(parsed.ok).toBe(false);
            expect(parsed.reason).toContain('[anti-hallucination/v1]');
            expect(parsed.issues).toContain('missing-proof');
            expect(strict.stderr).toBe('');
        }
    });

    it('rejects a malformed --verify-evidence request with a structured error', () => {
        const r = spawnSync('node', [TWIN, '--verify-evidence'], {
            input: 'not json',
            env: getEnvVars(),
            encoding: 'utf-8',
        });
        expect(r.status).toBe(1);
        expect(JSON.parse(r.stdout.trim())).toMatchObject({
            schemaVersion: 1,
            error: { code: 'malformed-request' },
        });
    });

    it('handles an off --verify-evidence request without running verification', () => {
        const r = spawnSync('node', [TWIN, '--verify-evidence'], {
            input: JSON.stringify({ schemaVersion: 1, responseText: 'The library returns JSON.' }),
            env: { ...getEnvVars(), SUPERSKILL_AH_MODE: 'off' },
            encoding: 'utf-8',
        });
        expect(r.status).toBe(0);
        const result = JSON.parse(r.stdout.trim());
        expect(result.schemaVersion).toBe(1);
        expect(result.mode).toBe('off');
        expect(Array.isArray(result.verdicts)).toBe(true);
    });
});
