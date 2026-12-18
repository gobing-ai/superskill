import { type DbAdapter, type DbBatchOp, EntityDao } from '@gobing-ai/ts-db';
import { and, eq, sql } from 'drizzle-orm';
import type { EmpiricalCaseOutcome, EvaluationDimension } from './evaluations';
import { evaluations, proposals } from './schema';

/** Input shape for inserting a proposal record. */
export interface ProposalInput {
    content_type: string;
    content_name: string;
    baseline_id?: number;
    proposal_json: object;
}

/** Full proposal row as returned from the store. */
export interface Proposal extends ProposalInput {
    id: number;
    status: 'draft' | 'accepted' | 'rejected';
    applied_at: string | null;
    verify_id: number | null;
    /** Epoch milliseconds (ts-db standardColumns createdAt). */
    created_at: number;
    /** Epoch milliseconds (ts-db standardColumns updatedAt). */
    updated_at: number;
}

/** Options for updating proposal status. */
export interface UpdateProposalStatusOpts {
    applied_at?: string | null;
    verify_id?: number | null;
}

/** Input for atomically persisting verification evaluations and linking an accepted proposal. */
export interface AcceptWithEvaluationsBatchInput {
    content_type: string;
    content_name: string;
    target_agent: string;
    proposal_db_id: number;
    aggregate: number;
    dimensions: Record<string, EvaluationDimension>;
    file_hash: string;
    empirical?: {
        hard: number;
        holdout_n: number;
        train_n: number;
        noise_floor?: number;
        rubric_delta?: number;
        non_inferiority_margin?: number;
        cases?: EmpiricalCaseOutcome[];
        evidence_status?: 'measured' | 'missing_cases' | 'missing_holdout' | 'unsupported_trace';
        evidence_scope?: string;
        missing_evidence?: string[];
    };
}

/** Data access object for the proposals table. */
export class ProposalDao extends EntityDao<typeof proposals.table, typeof proposals.table.id> {
    constructor(adapter: DbAdapter) {
        super(adapter, proposals.table, proposals.table.id, 'proposals', {
            insertSchema: proposals.insertSchema,
        });
    }

    /** Insert a new proposal. `proposal_json` is JSON-serialized. Status set to `'draft'`. */
    async insertProposal(record: ProposalInput): Promise<Proposal> {
        const row = await this.create({
            content_type: record.content_type,
            content_name: record.content_name,
            baseline_id: record.baseline_id ?? null,
            proposal_json: JSON.stringify(record.proposal_json),
            status: 'draft',
        });
        return deserializeProposal(row);
    }

    /** Update the status of a proposal by id, optionally setting `applied_at` and `verify_id`. */
    async updateProposalStatus(
        id: number,
        status: Proposal['status'],
        opts?: UpdateProposalStatusOpts,
    ): Promise<Proposal | undefined> {
        const data: Record<string, unknown> = { status };
        if (opts?.applied_at !== undefined) data.applied_at = opts.applied_at;
        if (opts?.verify_id !== undefined) data.verify_id = opts.verify_id;
        const row = await this.update(id, data);
        return row ? deserializeProposal(row as unknown as Record<string, unknown>) : undefined;
    }

    /** Get all proposals for a given content type and name, newest first. */
    async getProposals(contentType: string, contentName: string): Promise<Proposal[]> {
        const rows = await this.list({
            where: {
                and: [
                    { col: proposals.table.content_type, op: 'eq' as const, value: contentType },
                    { col: proposals.table.content_name, op: 'eq' as const, value: contentName },
                ],
            },
            orderBy: [{ col: proposals.table.createdAt, dir: 'desc' as const }],
        });
        return rows.map((r) => deserializeProposal(r as unknown as Record<string, unknown>));
    }

    /** Get all proposals with status `'draft'` across all content types, newest first. */
    async getPendingProposals(): Promise<Proposal[]> {
        const rows = await this.list({
            where: { col: proposals.table.status, op: 'eq' as const, value: 'draft' },
            orderBy: [{ col: proposals.table.createdAt, dir: 'desc' as const }],
        });
        return rows.map((r) => deserializeProposal(r as unknown as Record<string, unknown>));
    }

    /**
     * Atomically persist empirical (if present) and heuristic verification evaluation rows
     * and mark the draft proposal as `'accepted'` linked to the verification row via `verify_id`.
     *
     * @param input  Evaluation payloads and proposal primary key.
     * @throws       When the `DbAdapter.batch` transaction fails or the proposal is not in `'draft'` state.
     */
    async acceptWithEvaluationsBatch(input: AcceptWithEvaluationsBatchInput): Promise<void> {
        const nowMs = Date.now();
        const appliedAt = new Date(nowMs).toISOString();
        const drizzleDb = this.db;
        const ops: DbBatchOp[] = [];

        if (input.empirical) {
            const empiricalDimensions = JSON.stringify({
                empirical: {
                    score: input.empirical.hard,
                    hard: input.empirical.hard,
                    holdout_n: input.empirical.holdout_n,
                    train_n: input.empirical.train_n,
                    ...(input.empirical.noise_floor !== undefined ? { noise_floor: input.empirical.noise_floor } : {}),
                    ...(input.empirical.rubric_delta !== undefined
                        ? { rubric_delta: input.empirical.rubric_delta }
                        : {}),
                    ...(input.empirical.non_inferiority_margin !== undefined
                        ? { non_inferiority_margin: input.empirical.non_inferiority_margin }
                        : {}),
                    ...(input.empirical.cases !== undefined ? { cases: input.empirical.cases } : {}),
                    ...(input.empirical.evidence_status !== undefined
                        ? { evidence_status: input.empirical.evidence_status }
                        : {}),
                    ...(input.empirical.evidence_scope !== undefined
                        ? { evidence_scope: input.empirical.evidence_scope }
                        : {}),
                    ...(input.empirical.missing_evidence !== undefined
                        ? { missing_evidence: input.empirical.missing_evidence }
                        : {}),
                    note: `Behavior gate: holdout_n=${input.empirical.holdout_n}, train_n=${input.empirical.train_n}${input.empirical.evidence_scope ? `, scope=${input.empirical.evidence_scope}` : ''}${input.empirical.noise_floor !== undefined ? `, noise_floor=${input.empirical.noise_floor.toFixed(2)}` : ''}${input.empirical.rubric_delta !== undefined ? `, rubric_delta=${input.empirical.rubric_delta.toFixed(2)}` : ''}`,
                },
            });
            ops.push(
                drizzleDb
                    .insert(evaluations.table)
                    .values({
                        content_type: input.content_type,
                        content_name: input.content_name,
                        target_agent: input.target_agent,
                        operation: 'evolve',
                        aggregate: input.empirical.hard,
                        dimensions: empiricalDimensions,
                        createdAt: nowMs,
                        updatedAt: nowMs,
                    })
                    .toSQL(),
            );
        }

        ops.push(
            drizzleDb
                .insert(evaluations.table)
                .values({
                    content_type: input.content_type,
                    content_name: input.content_name,
                    target_agent: input.target_agent,
                    operation: 'evolve',
                    aggregate: input.aggregate,
                    dimensions: JSON.stringify(input.dimensions),
                    file_hash: input.file_hash,
                    scorer: 'heuristic',
                    createdAt: nowMs,
                    updatedAt: nowMs,
                })
                .toSQL(),
        );

        ops.push(
            drizzleDb
                .update(proposals.table)
                .set({
                    status: 'accepted',
                    applied_at: appliedAt,
                    verify_id: sql`last_insert_rowid()`,
                    updatedAt: nowMs,
                })
                .where(and(eq(proposals.table.id, input.proposal_db_id), eq(proposals.table.status, 'draft')))
                .toSQL(),
        );

        await this.adapter.batch(ops);

        const updated = (await this.getProposals(input.content_type, input.content_name)).find(
            (p) => p.id === input.proposal_db_id,
        );
        if (updated?.status !== 'accepted' || updated.verify_id === null) {
            throw new Error(`Cannot link verify evaluation: proposal ${input.proposal_db_id} not accepted.`);
        }
    }
}

/** Deserialize a raw row: parse the JSON `proposal_json` column. */
function deserializeProposal(row: Record<string, unknown>): Proposal {
    return {
        id: row.id as number,
        content_type: row.content_type as string,
        content_name: row.content_name as string,
        baseline_id: (row.baseline_id as number | null) ?? undefined,
        proposal_json: JSON.parse(row.proposal_json as string),
        status: row.status as Proposal['status'],
        applied_at: (row.applied_at as string | null) ?? null,
        verify_id: (row.verify_id as number | null) ?? null,
        created_at: row.createdAt as number,
        updated_at: row.updatedAt as number,
    };
}
