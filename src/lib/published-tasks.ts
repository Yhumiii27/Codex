import 'server-only';
import { and, eq, inArray, isNotNull, lt, sql } from 'drizzle-orm';
import { getDb, schema as s, type Db } from '@/db';
import { ctxFor, loadCtxRefs, type User } from './context';
import { SIM_ROLES, type SimRole } from './i18n';
import { logger } from './log';
import { myActions, type MyAction } from './queries';
import { CLOSED_KEPT_DAYS, closingOf, isSensitive, publicBase, TASK_TYPES, taskIdOf, taskLink, taskTitle, taskVersion, type TaskDoc } from './task-publication';
import { authMode, roleFromAccess } from '@/server/integrations/clavis/rules';

// Publication of Codex's tasks and approvals to the suite (Norma 2.4, contract norma/contrats/taches-v1.md, decision of
// the owner of 27 November 2026): the projection published_tasks, read by the view codex.pub_taches that Matrix defines
// from the reference query of src/server/publications/definitions.ts and gathers into matrix.pub_taches.
//
// What a person has to do is exactly what « À traiter » shows them (lib/queries.ts myActions: approval steps, revisions to
// draft again or to send, changes to graft, reviews and expiries falling due), computed with their context (lib/context.ts
// ctxFor): no routing rule of its own. Only the people linked to Clavis (users.clavis_person_id, set at their first
// sign-in) are published, with their role of clavis.pub_acces when Codex signs in through Clavis (a view that cannot be
// read leaves the projection as it is: fail closed, never a guess), their role in Codex otherwise (demonstration).
//
// Rewritten right after each write of the application (lib/actions.ts refresh, after the transaction commits: the reads of
// myActions go through getDb(), outside the transaction) and by the scheduled task « tasks » every 15 minutes, which also
// catches what the integrations change (Vigie's decisions, deposits, entry into force, dates falling due). An item that
// leaves « À traiter » stays 30 days as done or cancelled (an approval with its result), then goes; the journal keeps the
// history.

const log = logger('tasks');

export type PublishOutcome = { status: 'ok'; people: number; open: number; closed: number; removed: number } | { status: 'skipped'; reason: 'no_clavis_source' };

/** The Codex role of each person linked to Clavis, read in clavis.pub_acces; null when the view cannot be read. */
async function clavisRoles(db: Db): Promise<Map<string, SimRole | null> | null> {
  try {
    const { rows } = await db.$client.query<{ pid: string; r: Record<string, unknown> | string }>(
      `select v.personne_id::text as pid, to_jsonb(v) as r from clavis.pub_acces v where v.application = 'codex'`,
    );
    return new Map(rows.map((x) => [x.pid.toLowerCase(), roleFromAccess(typeof x.r === 'string' ? (JSON.parse(x.r) as Record<string, unknown>) : x.r)]));
  } catch (err) {
    log.info('clavis.pub_acces not readable: tasks not published', { err });
    return null;
  }
}

type Row = typeof s.publishedTasks.$inferInsert;

/** Rewrites the projection from « À traiter » of every person linked to Clavis. */
export async function publishTasks(db?: Db): Promise<PublishOutcome> {
  db ??= await getDb();
  const linked = (await db.select().from(s.users).where(and(isNotNull(s.users.clavisPersonId), eq(s.users.isSystem, false))));
  let roleOf: (u: User) => SimRole | null;
  if (authMode() === 'clavis') {
    const roles = linked.length ? await clavisRoles(db) : new Map<string, SimRole | null>();
    if (!roles) return { status: 'skipped', reason: 'no_clavis_source' };
    roleOf = (u) => roles.get(u.clavisPersonId!.toLowerCase()) ?? null;
  } else {
    roleOf = (u) => (SIM_ROLES.includes(u.role as SimRole) ? (u.role as SimRole) : 'collaborateur');
  }

  // What waits for each person now, as « À traiter » shows it to them.
  const items: { user: User; action: MyAction }[] = [];
  if (linked.length) {
    const refs = await loadCtxRefs(db);
    for (const user of linked) {
      const role = roleOf(user);
      if (!role) continue; // no access to Codex: nothing to do in it
      const ctx = await ctxFor(db, refs, user, role, 'fr');
      for (const action of await myActions(ctx)) items.push({ user, action });
    }
  }

  // The documents and circuits the items are about.
  const docIds = [...new Set(items.map((x) => x.action.docId))];
  const docs = docIds.length
    ? await db.select({ id: s.documents.id, title: s.documents.title, conf: s.documents.conf, typeCode: s.documents.typeCode, projectCode: s.documents.projectCode, projectConf: s.projects.confidentiality })
      .from(s.documents).leftJoin(s.projects, eq(s.projects.code, s.documents.projectCode)).where(inArray(s.documents.id, docIds))
    : [];
  const docBy = new Map(docs.map((d): [string, TaskDoc] => [d.id, { id: d.id, title: d.title, conf: d.conf, typeCode: d.typeCode, projectCode: d.projectCode, projectConfidential: d.projectConf === 'confidentiel' }]));
  const wfIds = [...new Set(items.filter((x) => x.action.kind === 'step').map((x) => x.action.key.slice('step:'.length)))];
  const stepOfWf = new Map((wfIds.length ? await db.select({ id: s.workflows.id, step: s.workflows.step }).from(s.workflows).where(inArray(s.workflows.id, wfIds)) : []).map((w) => [w.id, w.step]));

  const base = publicBase(process.env.CODEX_PUBLIC_URL);
  const wanted = new Map<string, Omit<Row, 'createdAt' | 'updatedAt'>>();
  for (const { user, action: a } of items) {
    const d = docBy.get(a.docId);
    if (!d) continue;
    const type = TASK_TYPES[a.kind];
    const taskId = taskIdOf(a, a.kind === 'step' ? stepOfWf.get(a.key.slice('step:'.length)) ?? null : null);
    wanted.set(`${taskId}\u0000${user.id}`, {
      taskId, userId: user.id, personId: user.clavisPersonId!, nature: type.nature, type: a.kind, typeLabel: type.fr, typeLabelEn: type.en,
      objectRef: d.id, title: taskTitle(d), state: 'a_faire', result: null, dueOn: a.due, priority: 'normale', actions: [...type.actions],
      sensitive: isSensitive(d), projectCode: d.projectCode, link: taskLink(base, a.href), version: taskVersion(a),
    });
  }

  const now = new Date().toISOString();
  const keptSince = new Date(Date.now() - CLOSED_KEPT_DAYS * 86_400_000).toISOString();
  return db.transaction(async (tx) => {
    const current = await tx.select().from(s.publishedTasks);
    let closed = 0;
    for (const [key, w] of wanted) {
      const prev = current.find((r) => `${r.taskId}\u0000${r.userId}` === key);
      const same = prev && prev.state === 'a_faire' && prev.title === w.title && prev.dueOn === w.dueOn && prev.version === w.version && prev.link === w.link
        && prev.personId === w.personId && prev.sensitive === w.sensitive && prev.projectCode === w.projectCode && prev.actions.join() === w.actions!.join();
      if (same) continue;
      if (prev) await tx.update(s.publishedTasks).set({ ...w, updatedAt: now }).where(and(eq(s.publishedTasks.taskId, w.taskId), eq(s.publishedTasks.userId, w.userId)));
      else await tx.insert(s.publishedTasks).values({ ...w, createdAt: now, updatedAt: now });
    }
    // Items that left « À traiter »: closed, with the result of an approval.
    const gone = current.filter((r) => (r.state === 'a_faire' || r.state === 'en_cours' || r.state === 'en_attente') && !wanted.has(`${r.taskId}\u0000${r.userId}`));
    for (const r of gone) {
      let step: { idx: number; assigneeId: string; date: string | null } | null = null;
      let wf: { step: number; outcome: string | null; closedBy: string | null } | null = null;
      const m = r.nature === 'approbation' ? /^step:(.+)-(\d+)$/.exec(r.taskId) : null;
      if (m) {
        [wf = null] = await tx.select({ step: s.workflows.step, outcome: s.workflows.outcome, closedBy: s.workflows.closedBy }).from(s.workflows).where(eq(s.workflows.id, m[1]));
        [step = null] = await tx.select({ idx: s.workflowSteps.idx, assigneeId: s.workflowSteps.assigneeId, date: s.workflowSteps.date }).from(s.workflowSteps)
          .where(and(eq(s.workflowSteps.workflowId, m[1]), eq(s.workflowSteps.idx, Number(m[2]))));
      }
      const end = closingOf(r.nature, step, wf, r.userId);
      await tx.update(s.publishedTasks).set({ state: end.state, result: end.result, actions: ['ouvrir'], updatedAt: now })
        .where(and(eq(s.publishedTasks.taskId, r.taskId), eq(s.publishedTasks.userId, r.userId)));
      closed++;
    }
    // Closed for more than 30 days, or of a person no longer linked to Clavis: no longer published.
    const removed = await tx.delete(s.publishedTasks).where(sql`(${inArray(s.publishedTasks.state, ['faite', 'annulee'])} and ${lt(s.publishedTasks.updatedAt, keptSince)})
      or ${s.publishedTasks.userId} not in (select u.id from ${s.users} u where u.clavis_person_id is not null and u.clavis_person_id = ${s.publishedTasks.personId})`).returning({ id: s.publishedTasks.taskId });
    return { status: 'ok' as const, people: new Set(items.map((x) => x.user.id)).size, open: wanted.size, closed, removed: removed.length };
  });
}

/**
 * After a write of the application (lib/actions.ts): the projection again. Never fails the action: a failure is logged and
 * the scheduled task « tasks » catches up.
 */
export async function republishTasks(): Promise<void> {
  try {
    await publishTasks();
  } catch (err) {
    log.warn('tasks not published after a write', { err });
  }
}
