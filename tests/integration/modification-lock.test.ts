import { rmSync } from 'node:fs';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { FILES_DIR, schema as s } from '@/db';
import { addWorkingVersion, cancelModification, createDocument, releaseModification, requestChange, requestValidation, restoreWorkingVersion, takeModification } from '@/lib/actions';
import { applyChangeDecision } from '@/lib/lifecycle';
import { holdActions, holdIssue } from '@/lib/modification';
import { submitChange } from '@/server/integrations/vigie';
import { addDoc, baseOf, fixClock, getChange, getRevision, journalOf, revisionStatuses, setupDb, viewOf, type DocSpec } from '../support/db';
import { actAs } from '../support/session';

// O-12 (owner's answer of 30 November 2026): the person who modifies a document holds the modification; nobody else
// uploads a working version nor starts the approval circuit, and no other change request opens on the document while it
// is in progress. Released at approval or cancellation, by its holder, or forced by a records manager with a reason. The
// ECO's designated author holds the revision it opens (O-12-eco: the ECO wins); no hold falls by itself (O-12-delai).

vi.mock('@/db', async (importOriginal) => {
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  return { ...(await importOriginal<typeof import('@/db')>()), FILES_DIR: mkdtempSync(join(tmpdir(), 'codex-test-files-')), getDb: async () => (await import('../support/db')).currentDb() };
});
vi.mock('next/headers', () => ({ cookies: async () => (await import('../support/session')).cookieStore() }));
vi.mock('next/cache', () => ({ refresh: () => {} }));

const db = setupDb();
fixClock(); // 10 October 2026, 10:00 in Paris

beforeAll(() => {
  vi.stubEnv('VIGIE_API_URL', '');
  vi.stubEnv('CODEX_STORAGE', 'local');
});
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(FILES_DIR, { recursive: true, force: true });
});

const ID = 'PRO-QUA-0001';

/** A in force, B drafted by writer (who holds it by default) with one working version. */
const withDraft = (over: Partial<DocSpec> = {}, holderId: 'writer' | 'owner' | 'manager' | null = 'writer') =>
  addDoc(db(), { id: ID, revisions: [{ letter: 'A', status: 'in_force' }, { letter: 'B', status: 'draft', modifierId: 'writer', holderId, versions: ['writer'] }], ...over });

function upload(name = 'b.pdf') {
  return async () => {
    const fd = new FormData();
    const v = await viewOf(db(), ID);
    fd.set('docId', ID);
    fd.set('file', new File([Buffer.from('%PDF-1.4\n%%EOF\n')], name, { type: 'application/pdf' }));
    fd.set('baseRevision', v.baseRevision);
    fd.set('baseVersion', v.baseVersion);
    return addWorkingVersion(fd);
  };
}

describe('pure rules (lib/modification.ts)', () => {
  it('only the holder passes', () => {
    expect(holdIssue('a', { holderId: 'a' })).toBeNull();
    expect(holdIssue('a', { holderId: 'b' })).toBe('other');
    expect(holdIssue('a', { holderId: null })).toBe('free');
  });

  it('what each person may do about the modification', () => {
    const v = { userId: 'a', recordsManager: false, mayWork: true, mayUpload: true };
    expect(holdActions(v, { holderId: null, status: 'draft' }, true)).toEqual({ take: true, release: false, force: false, cancel: false });
    expect(holdActions(v, { holderId: 'a', status: 'draft' }, true)).toEqual({ take: false, release: true, force: false, cancel: true });
    expect(holdActions(v, { holderId: 'a', status: 'draft' }, false).cancel).toBe(false);
    expect(holdActions(v, { holderId: 'a', status: 'in_review' }, true)).toEqual({ take: false, release: true, force: false, cancel: false });
    expect(holdActions({ ...v, recordsManager: true }, { holderId: 'b', status: 'draft' }, true)).toEqual({ take: false, release: false, force: true, cancel: true });
    expect(holdActions({ ...v, mayUpload: false }, { holderId: null, status: 'draft' }, true).take).toBe(false);
    expect(holdActions(v, { holderId: null, status: 'approved' }, true).take).toBe(false);
  });
});

describe('the holder alone uploads and requests approval', () => {
  it('a new document is held by its creator', async () => {
    actAs('writer');
    const fd = new FormData();
    for (const [k, v] of Object.entries({ title: 'Nouvelle procédure', origin: 'interne', attachment: 'none', typeCode: 'PRO', department: 'QUA', conf: 'interne', lang: 'fr', ownerId: 'owner', authorId: 'writer' })) fd.set(k, v);
    const res = await createDocument(fd);
    expect(res.ok).toBe(true);
    const [doc] = await db().select().from(s.documents).where(eq(s.documents.title, 'Nouvelle procédure'));
    expect(await getRevision(db(), doc.id, 'A')).toMatchObject({ holderId: 'writer', status: 'draft' });
  });

  it('refuses an upload and a validation request by the owner or a records manager, naming the holder', async () => {
    await withDraft();
    for (const who of ['owner', 'manager'] as const) {
      actAs(who);
      const up = await upload()();
      expect(up).toMatchObject({ ok: false });
      expect(!up.ok && up.error).toContain('Modification tenue par');
      expect(!up.ok && up.error).toContain('seule cette personne');
      const val = await requestValidation(ID, null, await baseOf(db(), ID));
      expect(val).toMatchObject({ ok: false });
      const b = await getRevision(db(), ID, 'B');
      const restored = await restoreWorkingVersion(ID, 1, { revisionId: b.id, n: 1 });
      expect(restored.ok).toBe(false);
    }
    expect(await revisionStatuses(db(), ID)).toEqual({ A: 'in_force', B: 'draft' });
    actAs('writer');
    expect((await upload()()).ok).toBe(true);
  });

  it('nobody uploads a modification nobody holds: it is taken first, by one person', async () => {
    await withDraft({}, null);
    actAs('writer');
    const refused = await upload()();
    expect(!refused.ok && refused.error).toContain('Personne ne tient la modification');
    actAs('owner');
    expect(await takeModification(ID)).toMatchObject({ ok: true });
    expect(await getRevision(db(), ID, 'B')).toMatchObject({ holderId: 'owner' });
    actAs('writer');
    expect((await takeModification(ID)).ok).toBe(false);
    actAs('auditor');
    expect((await takeModification(ID)).ok).toBe(false);
    actAs('owner');
    expect((await upload()()).ok).toBe(true);
    expect((await journalOf(db(), ID)).some((e) => e.action === 'mod_take' && e.userId === 'owner')).toBe(true);
  });
});

describe('release', () => {
  it('by its holder, reason optional; by a records manager only with a reason, journaled', async () => {
    await withDraft();
    actAs('owner');
    expect((await releaseModification(ID, '')).ok).toBe(false);
    actAs('writer');
    expect(await releaseModification(ID, '')).toMatchObject({ ok: true });
    expect(await getRevision(db(), ID, 'B')).toMatchObject({ holderId: null, heldSince: null });

    actAs('owner');
    expect((await takeModification(ID)).ok).toBe(true);
    actAs('manager');
    expect((await releaseModification(ID, '  ')).ok).toBe(false);
    expect(await releaseModification(ID, 'Titulaire absent')).toMatchObject({ ok: true });
    expect(await getRevision(db(), ID, 'B')).toMatchObject({ holderId: null });
    const forced = (await journalOf(db(), ID)).find((e) => e.action === 'mod_force');
    expect(forced).toMatchObject({ userId: 'manager', detail: expect.stringContaining('Titulaire absent') });
  });

  it('at approval: the revision approved no longer has a holder (database check)', async () => {
    // A type without circuit puts the revision in force at once: its holder publishes it.
    await withDraft({ typeCode: 'COR' }, 'manager');
    actAs('manager');
    expect((await requestValidation(ID, null, await baseOf(db(), ID))).ok).toBe(true);
    expect(await getRevision(db(), ID, 'B')).toMatchObject({ status: 'in_force', holderId: null });
    const b = await getRevision(db(), ID, 'B');
    await expect(db().update(s.revisions).set({ holderId: 'manager', heldSince: '2026-10-10T08:00:00Z' }).where(eq(s.revisions.id, b.id))).rejects.toThrow();
  });
});

describe('cancellation', () => {
  it('by the holder, with a reason: the revision is cancelled, the one in force stays', async () => {
    await withDraft();
    actAs('writer');
    expect((await cancelModification(ID, '')).ok).toBe(false);
    actAs('owner');
    expect((await cancelModification(ID, 'Inutile')).ok).toBe(false);
    actAs('writer');
    expect(await cancelModification(ID, 'Modification devenue inutile')).toMatchObject({ ok: true });
    expect(await revisionStatuses(db(), ID)).toEqual({ A: 'in_force', B: 'cancelled' });
    expect(await getRevision(db(), ID, 'B')).toMatchObject({ holderId: null });
  });

  it('never the first revision of a document', async () => {
    await addDoc(db(), { id: ID, revisions: [{ letter: 'A', status: 'draft', versions: ['owner'] }] });
    actAs('owner');
    expect((await cancelModification(ID, 'Abandon')).ok).toBe(false);
    expect(await revisionStatuses(db(), ID)).toEqual({ A: 'draft' });
  });
});

describe('one modification at a time', () => {
  it('a change request is refused while a revision is open, naming its holder to the drafting circle only', async () => {
    await withDraft();
    actAs('owner');
    const inCircle = await requestChange(ID, 'modification', 'Encore une', '');
    expect(inCircle.ok).toBe(false);
    expect(!inCircle.ok && inCircle.error).toContain('Une modification est déjà en cours');
    expect(!inCircle.ok && inCircle.error).toContain('writer');
    actAs('head');
    const outside = await requestChange(ID, 'modification', 'Encore une', '');
    expect(outside.ok).toBe(false);
    expect(!outside.ok && outside.error).toContain('Une modification est déjà en cours');
    expect(!outside.ok && outside.error).not.toContain('writer');
    // A withdrawal stays possible.
    expect((await requestChange(ID, 'obsolescence', 'Retrait', '')).ok).toBe(true);
  });

  it('the database refuses a second open revision', async () => {
    await withDraft();
    await expect(db().insert(s.revisions).values({ docId: ID, letter: 'C', status: 'draft', createdAt: '2026-10-10' })).rejects.toThrow();
  });

  it('the author an ECO designates holds the revision it opens (O-12-eco)', async () => {
    await addDoc(db(), { id: ID });
    const id = await db().transaction((tx) => submitChange(tx, { kind: 'modification', docId: ID, requesterId: 'owner', reason: 'r', description: '' }));
    expect(await db().transaction((tx) => applyChangeDecision(tx, id, { accepted: true, ecoRef: 'ECO-2026-001', modifierId: 'writer2' }, 'vigie'))).toEqual({ status: 'implemented' });
    expect(await getRevision(db(), ID, 'B')).toMatchObject({ status: 'draft', modifierId: 'writer2', holderId: 'writer2' });
    expect((await getChange(db(), id)).status).toBe('implemented');
  });
});
