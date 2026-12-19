import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { AH_MODE_ENV } from '../ah_guard';
import { getEnvVar, getEnvVars, setEnvVar } from '../lib/env';
import { isGlobalSilent, setGlobalSilent } from '../logger';
import { main, readStdinText, validateResponseText } from '../validate_response';

describe('validateResponseText', () => {
    it('allows empty response text', () => {
        expect(validateResponseText('')).toEqual({
            ok: true,
            reason: 'No response text provided',
        });
    });

    it('rejects non-compliant externally sourced claims', () => {
        const result = validateResponseText(
            'The library API added a new method in version 3.1 without any cited source or confidence level.',
        );

        expect(result.ok).toBe(false);
        expect(result.issues).toContain('source citations for API/library claims');
    });

    it('allows compliant externally sourced claims', () => {
        const result = validateResponseText(
            'According to the official documentation at https://api.example.com, ' +
                'the method is getUser(id: string): User. ' +
                '**Confidence**: HIGH. Source: https://api.example.com/docs',
        );

        expect(result.ok).toBe(true);
    });

    it('off allows a violation; shadow keeps the basic verdict; standard/strict block with claim reasons', () => {
        const violation =
            'The library API added a new method in version 3.1 without any cited source or confidence level.';
        expect(validateResponseText(violation, 'off')).toEqual({ ok: true, reason: 'Anti-hallucination disabled' });
        expect(validateResponseText(violation, 'shadow')).toEqual(validateResponseText(violation));
        for (const mode of ['standard', 'strict'] as const) {
            const verdict = validateResponseText(violation, mode);
            expect(verdict.ok).toBe(false);
            expect(verdict.reason).toContain('[anti-hallucination/v2]');
            expect(verdict.issues).toContain('missing-proof');
        }
    });

    it('keeps the empty-input reason under every mode', () => {
        expect(validateResponseText('', 'off')).toEqual({ ok: true, reason: 'No response text provided' });
        expect(validateResponseText('   ', 'off')).toEqual({ ok: true, reason: 'No response text provided' });
    });
});

describe('readStdinText', () => {
    it('returns stdin text when provided by the bounded reader', async () => {
        const text = await readStdinText(async () => 'stdin response', false);

        expect(text).toBe('stdin response');
    });

    it('returns undefined for blank stdin', async () => {
        expect(await readStdinText(async () => '   ', false)).toBeUndefined();
    });

    it('returns undefined when stdin cannot be read', async () => {
        expect(
            await readStdinText(async () => {
                throw new Error('boom');
            }, false),
        ).toBeUndefined();
    });

    it('never reads stdin on a TTY, so manual invocation cannot hang', async () => {
        let readAttempted = false;
        const text = await readStdinText(async () => {
            readAttempted = true;
            return 'should never be read';
        }, true);

        expect(text).toBeUndefined();
        expect(readAttempted).toBe(false);
    });
});

describe('direct entrypoint stdin', () => {
    it('exits within the idle budget when stdin stays open and silent', async () => {
        const proc = Bun.spawn(['bun', join(import.meta.dir, '..', 'validate_response.ts')], {
            stdin: 'pipe',
            stdout: 'pipe',
            stderr: 'pipe',
        });
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            const code = await Promise.race([
                proc.exited,
                new Promise<never>((_, reject) => {
                    timer = setTimeout(() => reject(new Error('validator remained blocked on open stdin')), 1_000);
                }),
            ]);
            expect(code).toBe(0);
        } finally {
            if (timer !== undefined) clearTimeout(timer);
            proc.stdin.end();
        }
    });
});

describe('main', () => {
    let previousSilentState = false;

    beforeEach(() => {
        previousSilentState = isGlobalSilent();
        setGlobalSilent(true);
    });

    afterEach(() => {
        setGlobalSilent(previousSilentState);
    });

    it('returns 0 when RESPONSE_TEXT is empty', async () => {
        const originalResponseText = getEnvVar('RESPONSE_TEXT');
        setEnvVar('RESPONSE_TEXT', '');

        try {
            expect(await main()).toBe(0);
        } finally {
            if (originalResponseText === undefined) {
                setEnvVar('RESPONSE_TEXT', undefined);
            } else {
                setEnvVar('RESPONSE_TEXT', originalResponseText);
            }
        }
    });

    it('returns 1 when RESPONSE_TEXT fails validation', async () => {
        const originalResponseText = getEnvVar('RESPONSE_TEXT');
        setEnvVar(
            'RESPONSE_TEXT',
            'The API method is getUser() which returns a user object and was introduced in version 2.0.',
        );

        try {
            expect(await main()).toBe(1);
        } finally {
            if (originalResponseText === undefined) {
                setEnvVar('RESPONSE_TEXT', undefined);
            } else {
                setEnvVar('RESPONSE_TEXT', originalResponseText);
            }
        }
    });

    it('returns 0 when RESPONSE_TEXT passes validation', async () => {
        const originalResponseText = getEnvVar('RESPONSE_TEXT');
        setEnvVar(
            'RESPONSE_TEXT',
            'According to the official documentation at https://api.example.com, ' +
                'the method is getUser(id: string): User. ' +
                '**Confidence**: HIGH. Source: https://api.example.com/docs',
        );

        try {
            expect(await main()).toBe(0);
        } finally {
            if (originalResponseText === undefined) {
                setEnvVar('RESPONSE_TEXT', undefined);
            } else {
                setEnvVar('RESPONSE_TEXT', originalResponseText);
            }
        }
    });
});

describe('main mode routing', () => {
    const violation = 'The library API added a new method in version 3.1 without any cited source or confidence level.';

    async function captureMain(mode: string | undefined): Promise<{ code: number; logs: string[]; errors: string[] }> {
        const originalResponseText = getEnvVar('RESPONSE_TEXT');
        const originalMode = getEnvVar(AH_MODE_ENV);
        const originalSilent = isGlobalSilent();
        const logs: string[] = [];
        const errors: string[] = [];
        const origLog = console.log;
        const origErr = console.error;
        setGlobalSilent(false);
        console.log = (...a: unknown[]) => logs.push(a.map(String).join(' '));
        console.error = (...a: unknown[]) => errors.push(a.map(String).join(' '));
        setEnvVar('RESPONSE_TEXT', violation);
        setEnvVar(AH_MODE_ENV, mode);
        try {
            const code = await main();
            return { code, logs, errors };
        } finally {
            console.log = origLog;
            console.error = origErr;
            setGlobalSilent(originalSilent);
            setEnvVar('RESPONSE_TEXT', originalResponseText);
            setEnvVar(AH_MODE_ENV, originalMode);
        }
    }

    it('off allows a violating response at exit 0 with no diagnostic', async () => {
        const { code, logs, errors } = await captureMain('off');
        expect(code).toBe(0);
        expect(JSON.parse(logs.join('\n'))).toEqual({ ok: true, reason: 'Anti-hallucination disabled' });
        expect(errors).toEqual([]);
    });

    it('an invalid mode falls back to basic with one stderr diagnostic that omits the raw value', async () => {
        const { code, logs, errors } = await captureMain('bogus-value');
        expect(code).toBe(1);
        expect(JSON.parse(logs.join('\n')).ok).toBe(false);
        expect(errors).toHaveLength(1);
        expect(errors[0]).toContain(AH_MODE_ENV);
        expect(errors[0]).not.toContain('bogus-value');
    });

    it('shadow keeps basic enforcement and exit 1', async () => {
        const { code, logs, errors } = await captureMain('shadow');
        expect(code).toBe(1);
        expect(JSON.parse(logs.join('\n')).ok).toBe(false);
        expect(errors).toEqual([]);
    });
});

describe('explicit --verify-evidence entrypoint', () => {
    const script = join(import.meta.dir, '..', 'validate_response.ts');
    const run = (args: string[], input: string, env: Record<string, string> = {}) => {
        const proc = spawnSync('bun', [script, ...args], {
            input,
            encoding: 'utf-8',
            env: { ...getEnvVars(), ...env },
        });
        return { status: proc.status, stdout: proc.stdout, stderr: proc.stderr };
    };

    it('rejects a malformed request with a stable structured error and exit 1', () => {
        const { status, stdout } = run(['--verify-evidence'], 'not json');
        expect(status).toBe(1);
        expect(JSON.parse(stdout.trim())).toEqual({
            schemaVersion: 1,
            error: { code: 'malformed-request', message: 'request is not valid JSON' },
        });
    });

    it('off request validates without running verification and exits 0', () => {
        const request = JSON.stringify({
            schemaVersion: 1,
            responseText: 'The library API returns JSON without a citation.',
        });
        const { status, stdout } = run(['--verify-evidence'], request, { SUPERSKILL_AH_MODE: 'off' });
        expect(status).toBe(0);
        const result = JSON.parse(stdout.trim());
        expect(result.schemaVersion).toBe(1);
        expect(result.mode).toBe('off');
        expect(Array.isArray(result.verdicts)).toBe(true);
        expect(result.metrics.tokens.status).toBe('unavailable');
    });

    it('basic request keeps v1 policy exit 1 and invalid mode diagnostic stays on stderr', () => {
        const request = JSON.stringify({
            schemaVersion: 1,
            responseText: 'The library API returns JSON without a citation.',
        });
        const { status, stdout, stderr } = run(['--verify-evidence'], request, {
            SUPERSKILL_AH_MODE: 'bogus-explicit-mode',
        });
        expect(status).toBe(1);
        const result = JSON.parse(stdout.trim());
        expect(result.mode).toBe('basic');
        expect(stderr).toContain('SUPERSKILL_AH_MODE');
        expect(stderr).not.toContain('bogus-explicit-mode');
    });

    it('ordinary raw-text validation ignores the explicit flag path when no flag is passed', () => {
        const { status, stdout } = run([], '', { RESPONSE_TEXT: 'The library API returns JSON without a citation.' });
        expect(status).toBe(1);
        const result = JSON.parse(stdout.trim());
        expect(result.ok).toBe(false);
        expect(result.schemaVersion).toBeUndefined();
    });

    it('in-process explicit path covers malformed requests, off requests and invalid-mode diagnostics', async () => {
        const originalSilent = isGlobalSilent();
        const originalMode = getEnvVar(AH_MODE_ENV);
        const logs: string[] = [];
        const errors: string[] = [];
        const origLog = console.log;
        const origErr = console.error;
        setGlobalSilent(false);
        console.log = (...a: unknown[]) => logs.push(a.map(String).join(' '));
        console.error = (...a: unknown[]) => errors.push(a.map(String).join(' '));
        try {
            expect(await main(['--verify-evidence'], async () => 'not json')).toBe(1);
            expect(JSON.parse(logs.join('\n'))).toMatchObject({ error: { code: 'malformed-request' } });

            logs.length = 0;
            setEnvVar(AH_MODE_ENV, 'off');
            const request = JSON.stringify({ schemaVersion: 1, responseText: 'The library API returns JSON.' });
            expect(await main(['--verify-evidence'], async () => request)).toBe(0);
            expect(JSON.parse(logs.join('\n')).mode).toBe('off');

            logs.length = 0;
            setEnvVar(AH_MODE_ENV, 'invalid-mode-value');
            expect(await main(['--verify-evidence'], async () => request)).toBe(1);
            expect(JSON.parse(logs.join('\n')).mode).toBe('basic');
            expect(errors).toContain('superskill: invalid SUPERSKILL_AH_MODE value; falling back to basic');
        } finally {
            console.log = origLog;
            console.error = origErr;
            setGlobalSilent(originalSilent);
            setEnvVar(AH_MODE_ENV, originalMode);
        }
    });
});
