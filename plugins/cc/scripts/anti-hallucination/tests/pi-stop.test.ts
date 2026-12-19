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
    const originalMode = getEnvVar(AH_MODE_ENV);
    // Pin basic mode: the ambient SUPERSKILL_AH_MODE must not leak v2 evidence rules into this test.
    setEnvVar(AH_MODE_ENV, 'basic');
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
    } finally {
        setEnvVar(AH_MODE_ENV, originalMode);
    }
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
        expect(JSON.stringify(emit('agent_before_settle', boundary(claim)))).toContain('[anti-hallucination/v1]');

        emit('session_start');
        setEnvVar(AH_MODE_ENV, 'standard');
        expect(JSON.stringify(emit('agent_before_settle', boundary(claim)))).toContain('[anti-hallucination/v2]');

        emit('session_start');
        const toolResult = {
            role: 'toolResult',
            toolCallId: 't1',
            toolName: 'bash',
            isError: false,
            content: [{ type: 'text', text: '0.4.70' }],
        };
        const messages = [
            { role: 'user', content: 'Check Spur version.' },
            {
                role: 'assistant',
                content: [{ type: 'toolCall', id: 't1', name: 'bash', arguments: { command: 'spur --version' } }],
            },
            toolResult,
            { role: 'assistant', content: 'The installed spur version is 0.4.70' },
        ];
        const settle = () =>
            emit('agent_before_settle', {
                ...boundary(''),
                context: { pendingMessages: [], llmMessages: messages },
            });
        expect(settle()).toBeUndefined();
        toolResult.isError = true;
        expect(JSON.stringify(settle())).toContain('[anti-hallucination/v2]');

        emit('session_start');
        setEnvVar(AH_MODE_ENV, 'strict');
        toolResult.isError = false;
        expect(settle()).toBeUndefined();
        messages.splice(3, 0, { role: 'user', content: 'What version is installed now?' });
        expect(JSON.stringify(settle())).toContain('[anti-hallucination/v2]');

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

it('keeps non-toolCall array parts as turn boundaries so stale tool evidence does not carry over', () => {
    const originalMode = getEnvVar(AH_MODE_ENV);
    setEnvVar(AH_MODE_ENV, 'standard');
    try {
        const handlers = new Map<string, (event: never) => unknown>();
        const host = {
            on(event: string, handler: (event: never) => unknown) {
                handlers.set(event, handler);
            },
        } as PiStopHost;
        installGuard(host);
        const emit = (name: string, event: unknown = {}) => handlers.get(name)?.(event as never);
        const messages = [
            { role: 'user', content: [{ type: 'text', text: 'Check Spur version.' }] },
            {
                role: 'assistant',
                content: [{ type: 'toolCall', id: 't1', name: 'bash', arguments: { command: 'spur --version' } }],
            },
            {
                role: 'toolResult',
                toolCallId: 't1',
                isError: false,
                content: [{ type: 'text', text: '0.4.70' }],
            },
            { role: 'assistant', content: [{ type: 'text', text: 'The installed spur version is 0.4.70' }] },
        ];
        const settle = () =>
            emit('agent_before_settle', {
                outcome: 'completed',
                entries: [],
                context: { pendingMessages: [], llmMessages: messages },
            });
        // Array-form text parts pair with the tool call/result as proof for the claim.
        expect(settle()).toBeUndefined();
        // A new array-form user prompt is a turn boundary: the earlier tool proof is stale.
        messages.splice(3, 0, { role: 'user', content: [{ type: 'text', text: 'Now check again.' }] });
        expect(JSON.stringify(settle())).toContain('[anti-hallucination/v2]');
    } finally {
        setEnvVar(AH_MODE_ENV, originalMode);
    }
});
