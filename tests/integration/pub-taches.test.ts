import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { schema as s } from '@/db';
import { decideStep } from '@/lib/actions';
import { publishTasks } from '@/lib/published-tasks';
import { PUB_TACHES, PUB_TACHES_COLUMNS } from '@/server/publications/definitions';
import { rowProblems, type TaskRow } from '@norma/charte/ds/task-rules';
import { addDoc, addWorkflow, fixClock, setupDb } from '../support/db';
import type { Person } from '../support/fixtures';
import { actAs } from '../support/session';

// Tasks and approvals published to the suite (Norma 2.4, contract norma/contrats/taches-v1.md): the projection
// published_tasks rewritten from « À traiter » of each person linked to Clavis, and the reference query of codex.pub_taches
// that Matrix applies (no migration creates it, M-18).

vi.mock('@/db', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/db')>()), getDb: async () => (await import('../support/db')).currentDb() }));
vi.mock('next/headers', () => ({ cookies: async () => (await import('../support/session')).cookieStore() }));
vi.mock('next/cache', () => ({ refresh: () => {} }));

const db = setupDb();
fixClock(); // 10 October 2026, 10:00 in Paris

const ID = 'PRO-QUA-0001';
const PIDS: Partial<Record<Person, string>> = {
  head: '11111111-1111-4111-8111-111111111111',
  owner: '22222222-2222-4222-8222-222222222222',
};

/** Links `who` to a Clavis person, as their first sign-in does. */
async function link(...who: Person[]) {
  for (const p of who) await db().update(s.users).set({ clavisPersonId: PIDS[p]! }).where(eq(s.users.id, p));
}

/** The rows of the reference query, as the view would give them to Matrix. */
async function view() {
  const res = await db().$client.query<Record<string, unknown>>(`select * from (${PUB_TACHES}) v order by tache_id, personne_id`);
  return res;
}

const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v == null ? null : String(v));
const asRow = (r: Record<string, unknown>) => ({ ...r, echeance: r.echeance instanceof Date ? r.echeance.toISOString().slice(0, 10) : r.echeance, cree_le: iso(r.cree_le), maj_le: iso(r.maj_le) }) as unknown as TaskRow;

async function inReview(opts: { conf?: 'interne' | 'confidentiel' } = {}) {
  await addDoc(db(), { id: ID, conf: opts.conf, revisions: [{ letter: 'A', status: 'in_force' }, { letter: 'B', status: 'in_review', versions: ['owner'] }] });
  await addWorkflow(db(), { id: 'W-1', docId: ID, letter: 'B', requesterId: 'owner', author: 'owner', approvers: ['head', 'quality'] });
}

afterEach(() => {
  delete process.env.CODEX_AUTH;
  delete process.env.CODEX_PUBLIC_URL;
});

describe('codex.pub_taches', () => {
  it('has the columns of the contract, in order, and rows the common check accepts', async () => {
    process.env.CODEX_PUBLIC_URL = 'https://codex.example';
    await link('head');
    await inReview();
    expect(await publishTasks(db())).toMatchObject({ status: 'ok', people: 1, open: 1 });
    const res = await view();
    expect(res.rows).toHaveLength(1);
    expect(Object.keys(res.rows[0])).toEqual([...PUB_TACHES_COLUMNS]);
    const row = asRow(res.rows[0]);
    expect(rowProblems(row)).toEqual([]);
    expect(row).toMatchObject({
      outil: 'codex', tache_id: 'step:W-1-1', nature: 'approbation', type: 'step', type_libelle: 'Étape de circuit de validation',
      objet_ref: ID, titre: `${ID} — ${ID}`, personne_id: PIDS.head, etat: 'a_faire', resultat: null, echeance: '2026-10-20',
      priorite: 'normale', actions: ['ouvrir', 'approuver', 'refuser', 'commenter'], decision_a_distance: false, sensible: false,
      lien: 'https://codex.example/validations?r=W-1',
    });
  });

  it('publishes only the people linked to Clavis', async () => {
    await inReview();
    expect(await publishTasks(db())).toMatchObject({ status: 'ok', people: 0, open: 0 });
    expect((await view()).rows).toEqual([]);
  });

  it('names a confidential document by its ID only, and marks it sensitive', async () => {
    await link('head');
    await inReview({ conf: 'confidentiel' });
    await publishTasks(db());
    const [row] = (await view()).rows;
    expect(row).toMatchObject({ titre: ID, sensible: true, decision_a_distance: false });
  });

  it('closes an approval once decided, with its result, right after the action; the next step is someone else’s', async () => {
    await link('head', 'owner');
    await inReview();
    await publishTasks(db());
    actAs('head');
    expect(await decideStep('W-1', true, 1)).toEqual({ ok: true });
    const rows = (await view()).rows.map(asRow);
    expect(rows.map((r) => [r.tache_id, r.personne_id, r.etat, r.resultat])).toEqual([['step:W-1-1', PIDS.head, 'faite', 'approuvee']]);
    expect(rowProblems(rows[0])).toEqual([]);
  });

  it('records a rejection as refused, and the revision sent back becomes the author’s task', async () => {
    await link('head', 'owner');
    await inReview();
    await publishTasks(db());
    actAs('head');
    expect(await decideStep('W-1', false, 1, 'incomplet')).toEqual({ ok: true });
    const rows = (await view()).rows.map(asRow);
    expect(rows.map((r) => [r.tache_id, r.personne_id, r.nature, r.etat, r.resultat])).toEqual([
      [`rejected:${ID}`, PIDS.owner, 'tache', 'a_faire', null],
      ['step:W-1-1', PIDS.head, 'approbation', 'faite', 'refusee'],
    ]);
    for (const r of rows) expect(rowProblems(r)).toEqual([]);
  });

  it('leaves the projection as it is while clavis.pub_acces cannot be read (sign-in through Clavis)', async () => {
    await link('head');
    await inReview();
    await publishTasks(db());
    process.env.CODEX_AUTH = 'clavis';
    expect(await publishTasks(db())).toEqual({ status: 'skipped', reason: 'no_clavis_source' });
    expect((await view()).rows).toHaveLength(1);
  });

  it('refuses a row out of the contract’s formats (the table’s constraints)', async () => {
    await link('head');
    const base = { taskId: 'step:W-9-1', userId: 'head', personId: PIDS.head!, nature: 'approbation' as const, type: 'step', typeLabel: 'x', typeLabelEn: 'x', title: 't', state: 'a_faire' as const, actions: ['ouvrir' as const], link: 'https://codex.example/', version: '1', createdAt: '2026-10-10T08:00:00Z', updatedAt: '2026-10-10T08:00:00Z' };
    await expect(db().insert(s.publishedTasks).values({ ...base, state: 'fini' as never })).rejects.toThrow();
    await expect(db().insert(s.publishedTasks).values({ ...base, link: '/validations' })).rejects.toThrow();
    await expect(db().insert(s.publishedTasks).values({ ...base, result: 'approuvee' })).rejects.toThrow();
    await expect(db().insert(s.publishedTasks).values({ ...base, actions: ['valider' as never] })).rejects.toThrow();
    await db().insert(s.publishedTasks).values(base);
  });
});
