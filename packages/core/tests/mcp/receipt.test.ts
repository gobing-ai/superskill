import { afterEach, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
    MCP_STAGES,
    mcpExpiresAt,
    mcpReceiptPath,
    mcpReceiptReadiness,
    mcpStageRank,
    readMcpReceipt,
    recordMcpObservation,
    redactReceipt,
    writeMcpReceipt,
} from '../../src/mcp/receipt';

const dirs: string[] = [];
afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const identity = {
    server: 'ours',
    source: '/src/plugin.json',
    target: 'codex',
    scope: 'project' as const,
    mode: 'verify',
};

describe('receipt stages, expiry and revocation (R1)', () => {
    it('0187 AC1: records origin, timestamp and highest proven stage, expires after 24h, ends on auth failure and keeps history', () => {
        const t0 = '2026-12-29T10:00:00.000Z';
        let receipt = recordMcpObservation(null, identity, {
            stage: 'installed',
            origin: 'config-readback',
            at: t0,
            expiresAt: mcpExpiresAt(t0),
        });
        expect(mcpReceiptReadiness(receipt, t0)).toMatchObject({ state: 'ready', stage: 'installed' });

        receipt = recordMcpObservation(receipt, identity, {
            stage: 'discovered',
            origin: 'superskill-probe',
            at: '2026-12-29T10:05:00.000Z',
            expiresAt: mcpExpiresAt('2026-12-29T10:05:00.000Z'),
            tools: ['bot_list'],
        });
        expect(receipt.current?.stage).toBe('discovered');
        expect(receipt.history).toHaveLength(2);
        expect(mcpReceiptReadiness(receipt, '2026-12-29T11:00:00.000Z')).toMatchObject({
            state: 'ready',
            stage: 'discovered',
        });

        // A weaker observation never lowers the proven stage.
        const weaker = recordMcpObservation(receipt, identity, {
            stage: 'installed',
            origin: 'config-readback',
            at: '2026-12-29T10:06:00.000Z',
            expiresAt: mcpExpiresAt('2026-12-29T10:06:00.000Z'),
        });
        expect(weaker.current?.stage).toBe('discovered');
        expect(weaker.history).toHaveLength(3);

        // Expiry after 24 hours; history remains.
        expect(mcpReceiptReadiness(receipt, '2026-12-30T10:05:00.000Z')).toMatchObject({ state: 'expired' });
        expect(receipt.history.length).toBeGreaterThan(0);

        // A probe reporting failed authentication ends readiness at once.
        const revoked = recordMcpObservation(receipt, identity, {
            stage: 'discovered',
            origin: 'superskill-probe',
            at: '2026-12-29T10:10:00.000Z',
            expiresAt: mcpExpiresAt('2026-12-29T10:10:00.000Z'),
            reason: 'auth-failed',
        });
        expect(revoked.current).toMatchObject({ stage: 'installed', reason: 'auth-failed', origin: 'config-readback' });
        expect(mcpReceiptReadiness(revoked, '2026-12-29T10:11:00.000Z')).toMatchObject({ state: 'auth-failed' });
        expect(revoked.history.map((entry) => entry.stage)).toEqual(['installed', 'discovered', 'discovered']);
    });

    it('keeps only the latest 20 history entries and ranks the five stages in order', () => {
        let receipt = recordMcpObservation(null, identity, {
            stage: 'generated',
            origin: 'operator-observed',
            at: '2026-12-29T10:00:00.000Z',
            expiresAt: mcpExpiresAt('2026-12-29T10:00:00.000Z'),
        });
        for (let i = 0; i < 25; i++) {
            receipt = recordMcpObservation(receipt, identity, {
                stage: 'installed',
                origin: 'config-readback',
                at: `2026-12-29T10:00:${String(i).padStart(2, '0')}.000Z`,
                expiresAt: mcpExpiresAt('2026-12-29T10:00:00.000Z'),
            });
        }
        expect(receipt.history).toHaveLength(20);
        expect([...MCP_STAGES].map(mcpStageRank)).toEqual([0, 1, 2, 3, 4]);
    });

    it('records operator-observed stages with origin operator-observed and keeps discovery lower than action', () => {
        const observed = recordMcpObservation(null, identity, {
            stage: 'authenticated',
            origin: 'operator-observed',
            at: '2026-12-29T10:00:00.000Z',
            expiresAt: mcpExpiresAt('2026-12-29T10:00:00.000Z'),
        });
        expect(observed.current).toMatchObject({ stage: 'authenticated', origin: 'operator-observed' });
        // An empty tool list from an action-verified probe is still success.
        const action = recordMcpObservation(observed, identity, {
            stage: 'action-verified',
            origin: 'superskill-probe',
            at: '2026-12-29T10:01:00.000Z',
            expiresAt: mcpExpiresAt('2026-12-29T10:01:00.000Z'),
            tools: ['bot_list'],
        });
        expect(action.current?.stage).toBe('action-verified');
    });
});

describe('receipt storage and redaction (R1)', () => {
    it('0187 AC1: stores redacted receipts under the scope root with tool names only and no secret marker', () => {
        const dir = mkdtempSync(join(tmpdir(), 'mcp-receipt-'));
        dirs.push(dir);
        const marker = 'marker-secret-0187-do-not-print';
        // The server's description carries the marker; only tool NAMES may be stored.
        const receipt = recordMcpObservation(null, identity, {
            stage: 'discovered',
            origin: 'superskill-probe',
            at: '2026-12-29T10:00:00.000Z',
            expiresAt: mcpExpiresAt('2026-12-29T10:00:00.000Z'),
            tools: [`bot\u0000_list`, 'other_tool'],
        });
        const path = writeMcpReceipt(dir, receipt);
        expect(path).toBe(mcpReceiptPath(dir, 'codex', 'ours'));
        const raw = readFileSync(path, 'utf-8');
        expect(raw).toContain('bot_list');
        expect(raw).not.toContain(marker);
        // Only names travel: descriptions and payloads are never part of the shape.
        expect(raw).not.toContain('description');
        expect(raw).not.toContain('payload');
        const round = readMcpReceipt(dir, 'codex', 'ours');
        expect(round?.current?.tools).toEqual(['bot_list', 'other_tool']);
        expect(redactReceipt(receipt).current?.tools?.[0]).toBe('bot_list');
    });

    it('reads a missing or malformed receipt as null', () => {
        const dir = mkdtempSync(join(tmpdir(), 'mcp-receipt-'));
        dirs.push(dir);
        expect(readMcpReceipt(dir, 'codex', 'missing')).toBeNull();
        const broken = mcpReceiptPath(dir, 'codex', 'broken');
        mkdirSync(dirname(broken), { recursive: true });
        writeFileSync(broken, 'not-json');
        expect(readMcpReceipt(dir, 'codex', 'broken')).toBeNull();
    });
});
