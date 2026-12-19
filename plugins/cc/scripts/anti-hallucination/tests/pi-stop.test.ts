import { expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { AH_MODE_ENV } from '../ah_guard';
import { getEnvVar, setEnvVar } from '../lib/env';
import installGuard, { type PiStopHost } from '../pi-stop';

it('declares the native Pi extension using the existing installer manifest contract', () => {
    const manifest = JSON.parse(readFileSync(new URL('../../../plugin.json', import.meta.url), 'utf8'));
    expect(manifest.extensions.pi).toEqual(['scripts/anti-hallucination/pi-stop.ts']);
});

it('continues Pi once for unsupported claims, preserves host boundaries, and resets on new user input', async () => {
    const handlers = new Map<string, (event: never) => unknown>();
    const host = {
        on(event: string, handler: (event: never) => unknown) {
            handlers.set(event, handler);
        },
    } as PiStopHost;
    installGuard(host);
    const emit = (name: string, event: unknown = {}) => handlers.get(name)?.(event as never);
    const claim = 'React version 99.0.0 is the latest release.';
    const boundary = (content: string, overrides = {}) => ({
        outcome: 'completed',
        entries: [{ type: 'custom', customType: 'other-extension', data: 'preserve' }],
        context: {
            canContinue: false,
            pendingMessages: [],
            llmMessages: [{ role: 'assistant', content }],
        },
        ...overrides,
    });
    expect(emit('agent_before_settle', boundary('Done. Tests passed.'))).toBeUndefined();
    expect(emit('agent_before_settle', boundary(claim, { outcome: 'aborted' }))).toBeUndefined();
    expect(emit('agent_before_settle', boundary(claim, { outcome: 'error' }))).toBeUndefined();
    expect(
        emit(
            'agent_before_settle',
            boundary(claim, {
                context: {
                    canContinue: true,
                    pendingMessages: [{}],
                    llmMessages: [{ role: 'assistant', content: claim }],
                },
            }),
        ),
    ).toBeUndefined();
    const feedback = emit('agent_before_settle', boundary(claim));
    expect(feedback).toMatchObject({
        continue: true,
        entries: [
            { type: 'custom', customType: 'other-extension', data: 'preserve' },
            { type: 'custom_message', customType: 'cc-anti-hallucination', display: true },
        ],
    });
    // H21 R7: the feedback carries the versioned tag and the terse reply instruction.
    expect(JSON.stringify(feedback)).toContain('[anti-hallucination/v1]');
    expect(JSON.stringify(feedback)).toContain('UNVERIFIED:');
    expect(emit('agent_before_settle', boundary(claim))).toBeUndefined();
    emit('input', { source: 'extension' });
    expect(emit('agent_before_settle', boundary(claim))).toBeUndefined();
    emit('input', { source: 'interactive' });
    expect(emit('agent_before_settle', boundary(claim))).toMatchObject({ continue: true });
    emit('session_start');
    expect(emit('agent_before_settle', boundary(claim))).toMatchObject({ continue: true });
});

it('off allows without continuing; shadow keeps the basic continuation; invalid emits one diagnostic', () => {
    const originalMode = getEnvVar(AH_MODE_ENV);
    const originalErr = console.error;
    const errors: string[] = [];
    console.error = (...a: unknown[]) => errors.push(a.map(String).join(' '));
    try {
        const handlers = new Map<string, (event: never) => unknown>();
        const host = {
            on(event: string, handler: (event: never) => unknown) {
                handlers.set(event, handler);
            },
        } as PiStopHost;
        installGuard(host);
        const emit = (name: string, event: unknown = {}) => handlers.get(name)?.(event as never);
        const claim = 'React version 99.0.0 is the latest release.';
        const boundary = (content: string) => ({
            outcome: 'completed',
            entries: [],
            context: { pendingMessages: [], llmMessages: [{ role: 'assistant', content }] },
        });

        setEnvVar(AH_MODE_ENV, 'off');
        expect(emit('agent_before_settle', boundary(claim))).toBeUndefined();
        expect(errors).toEqual([]);

        setEnvVar(AH_MODE_ENV, 'shadow');
        expect(emit('agent_before_settle', boundary(claim))).toMatchObject({ continue: true });

        emit('session_start');
        setEnvVar(AH_MODE_ENV, 'standard');
        expect(emit('agent_before_settle', boundary(claim))).toMatchObject({ continue: true });

        setEnvVar(AH_MODE_ENV, 'bogus-pi-mode');
        emit('session_start');
        expect(emit('agent_before_settle', boundary(claim))).toMatchObject({ continue: true });
        expect(errors).toHaveLength(1);
        expect(errors[0]).toContain(AH_MODE_ENV);
        expect(errors[0]).not.toContain('bogus-pi-mode');
    } finally {
        console.error = originalErr;
        setEnvVar(AH_MODE_ENV, originalMode);
    }
});
