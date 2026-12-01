import { and, eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { schema as s } from '@/db';
import { addDoc, addWorkflow, fixClock, getRevision, setupDb } from '../support/db';

// What is approved stays as it was approved, whatever writes it (src/db/index.ts FROZEN_APPROVALS, audit of
// 1 December 2026): the database refuses to change a revision in force or superseded, a decided step and a closed circuit,
// and lets through what legitimately follows them (in force → superseded, the cascade of a reclassification).

const db = setupDb();
fixClock('2026-10-10T08:00:00Z');

const ID = 'PRO-QUA-0001';
const refused = /cannot be changed/;
/** The database's own message of a refused statement (drizzle wraps it: Failed query…, caused by the database error). */
const failure = (p: PromiseLike<unknown>) => Promise.resolve(p).then(() => 'accepted', (e: Error & { cause?: Error }) => e.cause?.message ?? e.message);

describe('a revision in force or superseded is frozen', () => {
  it('refuses any change of a revision in force, its status included, except its replacement', async () => {
    await addDoc(db(), { id: ID, revisions: [{ letter: 'A', status: 'superseded' }, { letter: 'B', status: 'in_force' }] });
    const b = await getRevision(db(), ID, 'B');
    expect(await failure(db().update(s.revisions).set({ inForceAt: '2026-10-01' }).where(eq(s.revisions.id, b.id)))).toMatch(refused);
    expect(await failure(db().update(s.revisions).set({ status: 'draft' }).where(eq(s.revisions.id, b.id)))).toMatch(refused);
    expect(await failure(db().update(s.revisions).set({ status: 'superseded', supersededAt: '2026-10-10', modifierId: 'writer' }).where(eq(s.revisions.id, b.id)))).toMatch(refused);
    // Nothing changed: an UPDATE that leaves the row as it was passes.
    await db().update(s.revisions).set({ letter: 'B' }).where(eq(s.revisions.id, b.id));
    // Replaced by the next one: in force → superseded, with its day.
    await db().update(s.revisions).set({ status: 'superseded', supersededAt: '2026-10-10' }).where(eq(s.revisions.id, b.id));
    expect(await getRevision(db(), ID, 'B')).toMatchObject({ status: 'superseded', supersededAt: '2026-10-10', inForceAt: '2026-09-10' });
  });

  it('refuses any change of a superseded revision', async () => {
    await addDoc(db(), { id: ID, revisions: [{ letter: 'A', status: 'superseded' }, { letter: 'B', status: 'in_force' }] });
    const a = await getRevision(db(), ID, 'A');
    expect(await failure(db().update(s.revisions).set({ status: 'in_force' }).where(eq(s.revisions.id, a.id)))).toMatch(refused);
    expect(await failure(db().update(s.revisions).set({ supersededAt: '2026-10-01' }).where(eq(s.revisions.id, a.id)))).toMatch(refused);
  });

  it('leaves an open revision free, and follows a reclassification of its document', async () => {
    await addDoc(db(), { id: ID, revisions: [{ letter: 'A', status: 'in_force' }, { letter: 'B', status: 'draft' }] });
    const b = await getRevision(db(), ID, 'B');
    await db().update(s.revisions).set({ effectiveAt: '2026-11-01' }).where(eq(s.revisions.id, b.id));
    await db().update(s.documents).set({ id: 'PRO-QUA-0002' }).where(eq(s.documents.id, ID));
    expect((await getRevision(db(), 'PRO-QUA-0002', 'A')).status).toBe('in_force');
  });
});

describe('a decided step and a closed circuit are frozen', () => {
  const step = (wf: string, idx: number) => and(eq(s.workflowSteps.workflowId, wf), eq(s.workflowSteps.idx, idx));

  it('refuses any change of a decided step, and lets the current one be reassigned', async () => {
    await addDoc(db(), { id: ID, revisions: [{ letter: 'A', status: 'in_review' }] });
    await addWorkflow(db(), { id: 'W-1', docId: ID, letter: 'A', requesterId: 'owner', author: 'owner', approvers: ['quality', 'head'], step: 2 });
    await db().update(s.workflowSteps).set({ date: '2026-10-05' }).where(step('W-1', 1));
    expect(await failure(db().update(s.workflowSteps).set({ assigneeId: 'head' }).where(step('W-1', 1)))).toMatch(refused);
    expect(await failure(db().update(s.workflowSteps).set({ date: null }).where(step('W-1', 1)))).toMatch(refused);
    await db().update(s.workflowSteps).set({ assigneeId: 'manager' }).where(step('W-1', 2));
  });

  it('refuses any change of a closed circuit and of its steps, and follows a reclassification', async () => {
    await addDoc(db(), { id: ID, revisions: [{ letter: 'A', status: 'in_force' }] });
    await addWorkflow(db(), { id: 'W-1', docId: ID, letter: 'A', requesterId: 'owner', author: 'owner', approvers: ['quality'], outcome: 'approved' });
    expect(await failure(db().update(s.workflows).set({ outcome: 'rejected' }).where(eq(s.workflows.id, 'W-1')))).toMatch(refused);
    expect(await failure(db().update(s.workflows).set({ reason: 'après coup' }).where(eq(s.workflows.id, 'W-1')))).toMatch(refused);
    expect(await failure(db().update(s.workflowSteps).set({ assigneeId: 'head' }).where(step('W-1', 1)))).toMatch(refused);
    await db().update(s.documents).set({ id: 'PRO-QUA-0002' }).where(eq(s.documents.id, ID));
    const [w] = await db().select().from(s.workflows).where(eq(s.workflows.id, 'W-1'));
    expect(w).toMatchObject({ docId: 'PRO-QUA-0002', outcome: 'approved' });
  });

  it('lets a running circuit be closed', async () => {
    await addDoc(db(), { id: ID, revisions: [{ letter: 'A', status: 'in_review' }] });
    await addWorkflow(db(), { id: 'W-1', docId: ID, letter: 'A', requesterId: 'owner', author: 'owner', approvers: ['quality'] });
    await db().update(s.workflows).set({ outcome: 'recalled', closedBy: 'owner', closedAt: '2026-10-10' }).where(eq(s.workflows.id, 'W-1'));
  });
});

describe('the state columns have their domain in the database (Norma § 4)', () => {
  it('refuses a value outside the domain of a state', async () => {
    await addDoc(db(), { id: ID, revisions: [{ letter: 'A', status: 'draft', holderId: null }] });
    const a = await getRevision(db(), ID, 'A');
    const set = (v: Record<string, string>) => db().update(s.documents).set(v as never).where(eq(s.documents.id, ID));
    expect(await failure(set({ conf: 'secret' }))).toMatch(/documents_conf_check/);
    expect(await failure(set({ status: 'superseded' }))).toMatch(/documents_status_check/);
    expect(await failure(set({ state: 'deleted' }))).toMatch(/documents_state_check/);
    expect(await failure(db().update(s.revisions).set({ status: 'published' as never }).where(eq(s.revisions.id, a.id)))).toMatch(/revisions_status_check/);
  });
});
