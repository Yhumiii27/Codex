import 'server-only';
import { cache } from 'react';
import { and, eq, inArray } from 'drizzle-orm';
import { baseCounts, type TaskRow } from '@norma/charte/ds/task-rules';
import { getDb, schema as s } from '@/db';
import { readSuiteTasks, type SuiteTasks } from '@/server/integrations/matrix/tasks';
import type { Ctx } from './context';
import { todayIso } from './format';
import { myTodo } from './queries';
import { mergeSuite, ownTaskRow, suiteTasksMode } from './suite-tasks-rules';
import { taskIdOf } from './task-publication';

// « Mes tâches » and « Mes approbations » (Norma 2.4, norma/charte/COQUE.md § 2 bis): Codex's own items, live from
// « À traiter » (lib/queries.ts myActions) and closed lately (projection published_tasks), always shown, even when Matrix
// cannot be read; then the other tools' items read in matrix.pub_taches (src/server/integrations/matrix/tasks.ts).

export type PersonTasks = SuiteTasks & { today: string };

/** Codex's own rows of the person: open from « À traiter », closed lately from the projection (with their result). */
async function ownRows(ctx: Ctx): Promise<TaskRow[]> {
  const db = await getDb();
  const items = (await myTodo(ctx)).items;
  const personId = ctx.user.clavisPersonId ?? ctx.user.id;
  const wfIds = [...new Set(items.filter((a) => a.kind === 'step').map((a) => a.key.slice('step:'.length)))];
  const stepOf = new Map((wfIds.length ? await db.select({ id: s.workflows.id, step: s.workflows.step }).from(s.workflows).where(inArray(s.workflows.id, wfIds)) : []).map((w) => [w.id, w.step]));
  const now = new Date().toISOString();
  const open = items.map((a) => ownTaskRow(a, {
    taskId: taskIdOf(a, a.kind === 'step' ? stepOf.get(a.key.slice('step:'.length)) ?? null : null), personId, lang: ctx.lang, now,
  }));
  const closed = await db.select().from(s.publishedTasks)
    .where(and(eq(s.publishedTasks.userId, ctx.user.id), inArray(s.publishedTasks.state, ['faite', 'annulee'])));
  const openIds = new Set(open.map((r) => r.tache_id));
  return [
    ...open,
    ...closed.filter((r) => !openIds.has(r.taskId)).map((r): TaskRow => ({
      outil: 'codex', tache_id: r.taskId, nature: r.nature, type: r.type, type_libelle: ctx.lang === 'en' ? r.typeLabelEn : r.typeLabel, type_libelle_en: r.typeLabelEn,
      objet_ref: r.objectRef, titre: r.title, personne_id: r.personId, pour_le_compte_de: null, etat: r.state, resultat: r.result ?? null,
      echeance: r.dueOn, priorite: r.priority, actions: ['ouvrir'], decision_a_distance: false, sensible: r.sensitive, projet: r.projectCode,
      site: null, filiale: null, lien: r.link, version: r.version, cree_le: r.createdAt, maj_le: r.updatedAt,
    })),
  ];
}

/** Every task and approval of the person in the whole suite, Codex's own first-hand (cached per request). */
export const personTasks = cache(async (ctx: Ctx): Promise<PersonTasks> => {
  const today = todayIso();
  const [suite, own] = await Promise.all([
    readSuiteTasks(await getDb(), { mode: suiteTasksMode(), personId: ctx.user.clavisPersonId ?? null, today }),
    ownRows(ctx),
  ]);
  return { ...suite, rows: mergeSuite(suite.rows, own), today };
});

/**
 * Badges of « Mes tâches » and « Mes approbations » for the other tools only: the sidebar adds Codex's own open items from
 * « À traiter » as the bell holds them (kept current after a client navigation, components/shell/AppProvider.tsx).
 */
export async function otherToolsCounts(ctx: Ctx): Promise<{ tasks: number; approvals: number }> {
  return baseCounts((await personTasks(ctx)).rows.filter((r) => r.outil !== 'codex'));
}
