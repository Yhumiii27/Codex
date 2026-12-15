import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { schema as s } from '@/db';
import { getCtx } from '@/lib/context';
import { otherToolsCounts, personTasks } from '@/lib/suite-tasks';
import { readSuiteTasks } from '@/server/integrations/matrix/tasks';
import { addDoc, addWorkflow, fixClock, setupDb } from '../support/db';
import { actAs } from '../support/session';

// « Mes tâches » and « Mes approbations » of the whole suite (Norma 2.4, contract norma/contrats/taches-v1.md § 4):
// matrix.pub_taches read for the person signed in only, a view that cannot be read is a banner (never an error), and
// Codex's own items always shown, each task once.

vi.mock('@/db', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/db')>()), getDb: async () => (await import('../support/db')).currentDb() }));
vi.mock('next/headers', () => ({ cookies: async () => (await import('../support/session')).cookieStore() }));
vi.mock('next/cache', () => ({ refresh: () => {} }));

const db = setupDb();
fixClock(); // 10 October 2026, 10:00 in Paris
const TODAY = '2026-10-10';
const HEAD = '11111111-1111-4111-8111-111111111111';
const OTHER = '33333333-3333-4333-8333-333333333333';
// Under npm run test:pg the role cannot create the stand-in schema matrix (as codex_app on the shared server).
const PG = !!process.env.CODEX_TEST_DATABASE_URL?.trim();

afterEach(() => { vi.unstubAllEnvs(); });

/** A stand-in for Matrix's views (tables of the same columns), with rows of two people. */
async function matrix(extra = '') {
  await db().$client.exec(`create schema matrix;
    create table matrix.pub_taches (outil text, tache_id text, nature text, type text, type_libelle text, type_libelle_en text, objet_ref text, titre text,
      personne_id uuid, pour_le_compte_de uuid, etat text, resultat text, echeance date, priorite text, actions text[], decision_a_distance boolean,
      sensible boolean, projet text, site text, filiale text, lien text, version text, cree_le timestamptz, maj_le timestamptz);
    create table matrix.pub_taches_sources (outil text, etat text, verifie_le timestamptz, message text);
    insert into matrix.pub_taches values
      ('keystone', 'activity:HLT-026-1', 'tache', 'activity', 'Activité', 'Activity', 'HLT-026', 'Note de calcul', '${HEAD}', null, 'a_faire', null, '2026-10-12', 'normale', '{ouvrir}', false, false, 'HLT-026', null, null, 'https://keystone.example/p/HLT-026', '1', now(), now()),
      ('vigie', 'action:AC-1', 'tache', 'action', 'Action QSE', 'QHSE action', 'AC-1', 'Action d’un autre', '${OTHER}', null, 'a_faire', null, null, 'normale', '{ouvrir}', false, false, null, null, null, 'https://vigie.example/a/AC-1', '1', now(), now()),
      ('vigie', 'eco:ECO-1:pm', 'approbation', 'eco_key', 'Clé ECO', 'ECO key', 'ECO-1', 'Clé en suppléance', '${OTHER}', '${HEAD}', 'a_faire', null, '2026-10-09', 'haute', '{ouvrir,approuver,refuser}', false, false, null, null, null, 'https://vigie.example/e/ECO-1', '1', now(), now()),
      ('keystone', 'bad', 'tache', 'activity', 'Activité', 'Activity', null, 'Hors contrat', '${HEAD}', null, 'inconnu', null, null, 'normale', '{ouvrir}', false, false, null, null, null, 'relatif', '1', now(), now())
      ${extra};
    insert into matrix.pub_taches_sources values ('keystone', 'ok', now(), null), ('cursus', 'illisible', now(), 'droit refusé');`);
}
const dropMatrix = () => db().$client.exec('drop schema if exists matrix cascade');

describe('reading matrix.pub_taches (CODEX_SUITE_TASKS=views)', () => {
  it('gives the banner « Matrix : source indisponible » when the view cannot be read, never an error', async () => {
    expect(await readSuiteTasks(db(), { mode: 'views', personId: HEAD, today: TODAY })).toEqual({ rows: [], unavailable: ['matrix'], simulated: false });
  });

  it('reads nothing when off, or for a person not linked to Clavis', async () => {
    expect(await readSuiteTasks(db(), { mode: 'off', personId: HEAD, today: TODAY })).toEqual({ rows: [], unavailable: [], simulated: false });
    expect(await readSuiteTasks(db(), { mode: 'views', personId: null, today: TODAY })).toEqual({ rows: [], unavailable: [], simulated: false });
  });

  it('simulates other tools only in the demonstration', async () => {
    const r = await readSuiteTasks(db(), { mode: 'simulation', personId: null, today: TODAY });
    expect(r.simulated).toBe(true);
    expect(r.rows.length).toBeGreaterThan(0);
    expect(r.rows.some((x) => x.outil === 'codex')).toBe(false);
  });

  it.skipIf(PG)('keeps the person’s rows and their stand-ins only, leaves out a row out of the contract, names the unreadable sources', async () => {
    await matrix();
    try {
      const r = await readSuiteTasks(db(), { mode: 'views', personId: HEAD, today: TODAY });
      expect(r.rows.map((x) => x.tache_id).sort()).toEqual(['activity:HLT-026-1', 'eco:ECO-1:pm']);
      expect(r.rows.find((x) => x.tache_id === 'activity:HLT-026-1')!.echeance).toBe('2026-10-12');
      expect(r.unavailable).toEqual(['cursus']);
    } finally {
      await dropMatrix();
    }
  });

  it.skipIf(PG)('gives an empty list, without a banner, while Matrix gathers nothing yet', async () => {
    await matrix();
    try {
      await db().$client.exec('delete from matrix.pub_taches; delete from matrix.pub_taches_sources');
      expect(await readSuiteTasks(db(), { mode: 'views', personId: HEAD, today: TODAY })).toEqual({ rows: [], unavailable: [], simulated: false });
    } finally {
      await dropMatrix();
    }
  });
});

describe('the person’s tasks: Codex’s own and the other tools’', () => {
  async function stepForHead() {
    await addDoc(db(), { id: 'PRO-QUA-0001', revisions: [{ letter: 'A', status: 'in_force' }, { letter: 'B', status: 'in_review', versions: ['owner'] }] });
    await addWorkflow(db(), { id: 'W-1', docId: 'PRO-QUA-0001', letter: 'B', requesterId: 'owner', author: 'owner', approvers: ['head', 'quality'] });
    await db().update(s.users).set({ clavisPersonId: HEAD }).where(eq(s.users.id, 'head'));
  }

  it('shows Codex’s own items even when Matrix cannot be read', async () => {
    vi.stubEnv('CODEX_SUITE_TASKS', 'views');
    await stepForHead();
    actAs('head');
    const t = await personTasks(await getCtx());
    expect(t.unavailable).toEqual(['matrix']);
    expect(t.rows.map((r) => [r.outil, r.nature, r.tache_id.startsWith('step:W-1'), r.lien.startsWith('/validations?r=W-1')])).toEqual([['codex', 'approbation', true, true]]);
    expect(await otherToolsCounts(await getCtx())).toEqual({ tasks: 0, approvals: 0 });
  });

  it.skipIf(PG)('counts each task once: Codex’s row read back from Matrix gives way to the live one', async () => {
    vi.stubEnv('CODEX_SUITE_TASKS', 'views');
    await stepForHead();
    await matrix(`, ('codex', 'step:W-1-1', 'approbation', 'step', 'Étape', 'Approval step', 'PRO-QUA-0001', 'PRO-QUA-0001 — ancien titre', '${HEAD}', null, 'a_faire', null, null, 'normale', '{ouvrir,approuver,refuser}', false, false, null, null, null, 'https://codex.example/validations?r=W-1', '0', now(), now())`);
    try {
      actAs('head');
      const t = await personTasks(await getCtx());
      expect(t.rows.filter((r) => r.outil === 'codex')).toHaveLength(1);
      expect(t.rows.find((r) => r.outil === 'codex')!.titre).not.toContain('ancien titre');
      expect(t.rows.map((r) => r.outil).sort()).toEqual(['codex', 'keystone', 'vigie']);
      expect(await otherToolsCounts(await getCtx())).toEqual({ tasks: 1, approvals: 1 });
    } finally {
      await dropMatrix();
    }
  });
});
