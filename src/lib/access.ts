import 'server-only';
import { cache } from 'react';
import { and, eq, inArray, isNotNull, or, sql, type SQL, type SQLWrapper } from 'drizzle-orm';
import { getDb, schema as s, type Db } from '@/db';
import type { Conf } from '@/db/schema';
import { TEMPLATE_TYPE } from './codes';
import type { Ctx } from './context';
import { CURSUS_ACTOR, HR_RECORD_READER, isRestrictedRecord } from './records';

// Who sees what (docs/modele-cible.md §5).

type AccessDoc = { id: string; ownerId: string; department: string; projectCode: string | null; conf: string; state: string; revInForce: string | null };
type Q = Db | Parameters<Parameters<Db['transaction']>[0]>[0];

/** The person whose access is checked: the simulated user, or another person (default modifier of an accepted ECO). */
export type Viewer = Pick<Ctx, 'user' | 'seesAll' | 'can'>;

/** Revision statuses of a revision open on a document: drafted, under review, approved waiting for its effective date. */
const OPEN_REVISION = ['draft', 'in_review', 'approved'] as const;
type OpenStatus = (typeof OPEN_REVISION)[number];
const isOpenRevision = (status: string | null | undefined): status is OpenStatus => (OPEN_REVISION as readonly string[]).includes(status ?? '');

/**
 * What an access index holds. Without `users` nor `docs`, everything (the reference the tests compare with). Otherwise
 * only the rows of these people (`users`: membership of each of them, on any document) and of these documents (`docs`:
 * every member of each of them, and of the teams of their projects); asking about anything else throws rather than answer
 * wrong (Members), so that a forgotten scope fails loudly instead of hiding or showing a document.
 */
export type AccessScope = { users?: readonly string[]; docs?: readonly { id: string; projectCode: string | null }[] };

/**
 * Who is around a document for one relation (named readers, designated authors…): `has(user)` answers for a person of
 * the scope or on a document of the scope; listing or counting needs the document in the scope.
 */
export type Who = Pick<ReadonlySet<string>, 'has' | 'size'> & Iterable<string>;
export class Members implements Who {
  constructor(private readonly set: ReadonlySet<string>, private readonly whole: boolean, private readonly users: ReadonlySet<string> | null, private readonly what: string) {}
  has(userId: string): boolean {
    if (!this.whole && !this.users?.has(userId)) throw new Error(`access index: ${this.what}, ${userId} is outside its scope`);
    return this.set.has(userId);
  }
  get size(): number {
    if (!this.whole) throw new Error(`access index: ${this.what} cannot be counted outside its scope`);
    return this.set.size;
  }
  [Symbol.iterator](): Iterator<string> {
    if (!this.whole) throw new Error(`access index: ${this.what} cannot be listed outside its scope`);
    return this.set[Symbol.iterator]();
  }
}

/** `column` is one of `values`, passed as one array (an empty one selects nothing). */
const among = (column: SQLWrapper, values: readonly string[]) => sql`${column} = any(${sql.param([...values])}::text[])`;

// ── Confidential Keystone projects (D-33, decision of the owner of 27 November 2026) ──
// « Tous les projets industriels ou R&D doivent être dans Keystone ; c'est donc Keystone qui donnera le niveau de
// confidentialité […] (valable aussi pour les documents dans Codex). » A document attached to a project Keystone marks
// confidential (projects.confidentiality, mirrored from keystone.pub_projets) exists only for the project's team: its
// manager (projects.manager_id, Keystone's project lead) and the people of keystone.pub_equipes_projets (project_team),
// matched to a Codex user by Clavis person id, else by personnel number. For anyone else it is absent everywhere
// (lists, search, counters, exports, its pages answer « introuvable »), records managers included unless they are on
// the team; for a member, Codex's own rules still apply on top (conf, drafting circle, permissions): the stricter wins.
// Décision du 30 novembre 2026 (« oui applique la même règle dans Ingenium et Codex », CF-1 of Keystone): Keystone's
// portfolio director (users.keystone_director, the Keystone role `director` read in clavis.pub_acces) passes the gate of
// every confidential project, on its team or not; Codex's own rules still apply after it, and it does not make them a
// member of the project team (conf « confidentiel » still asks for department, team or named reader).

/**
 * The projects user `me` is on the team of, as an SQL condition on a row `p` of projects: their manager, or a person of
 * project_team matched by Clavis person id or personnel number.
 */
function projectMemberSql(me: string): SQL {
  return sql`(p.manager_id = ${me} or exists (select 1 from project_team t join users u on u.id = ${me}
    where t.project_code = p.code and ((t.clavis_person_id is not null and u.clavis_person_id is not null and lower(t.clavis_person_id) = u.clavis_person_id::text)
      or (t.matricule is not null and u.matricule is not null and t.matricule = u.matricule))))`;
}

/** The codes of the confidential projects `me` is not on the team of: their documents do not exist for them. */
function closedProjectsSql(me: string): SQL {
  return sql`select p.code from projects p where p.confidentiality = 'confidentiel' and not ${projectMemberSql(me)}
    and not exists (select 1 from users d where d.id = ${me} and d.keystone_director)`;
}

/**
 * The confidential projects and, for each, the Codex users it is open to (`users`: these people only; null: everyone):
 * its team, and Keystone's portfolio directors (users.keystone_director). A handful of rows: the confidential projects
 * are few, their teams small.
 */
async function confidentialMembers(q: Q, users: readonly string[] | null): Promise<Map<string, Set<string>>> {
  const rows = await q.select({ code: s.projects.code, managerId: s.projects.managerId }).from(s.projects).where(eq(s.projects.confidentiality, 'confidentiel'));
  const out = new Map(rows.map((r) => [r.code, new Set<string>()]));
  if (!rows.length || (users && !users.length)) return out;
  const wanted = (id: string) => !users || users.includes(id);
  rows.forEach((r) => { if (wanted(r.managerId)) out.get(r.code)!.add(r.managerId); });
  const t = s.projectTeam, u = s.users;
  const team = await q.select({ code: t.projectCode, userId: u.id }).from(t)
    .innerJoin(u, or(
      and(isNotNull(t.clavisPersonId), isNotNull(u.clavisPersonId), sql`lower(${t.clavisPersonId}) = ${u.clavisPersonId}::text`),
      and(isNotNull(t.matricule), isNotNull(u.matricule), eq(t.matricule, u.matricule)),
    ))
    .where(and(inArray(t.projectCode, rows.map((r) => r.code)), users ? among(u.id, users) : undefined));
  team.forEach((m) => { if (wanted(m.userId)) out.get(m.code)?.add(m.userId); });
  const directors = await q.select({ id: u.id }).from(u).where(and(eq(u.keystoneDirector, true), users ? among(u.id, users) : undefined));
  for (const d of directors) for (const open of out.values()) open.add(d.id);
  return out;
}

/**
 * The project codes `userId` may see (D-33): every project but the confidential ones they are not on the team of. For
 * the project lists of the interface (lib/context.ts): a confidential project never appears for others.
 */
export async function openProjectCodes(q: Q, userId: string, codes: readonly string[]): Promise<Set<string>> {
  const confidential = await confidentialMembers(q, [userId]);
  return new Set(codes.filter((c) => !confidential.has(c) || confidential.get(c)!.has(userId)));
}

/** Is the document's project open to the viewer (D-33)? Checked before every other rule, records managers included. */
export function projectOpenTo(v: Pick<Viewer, 'user'>, d: { projectCode: string | null }, ix: AccessIndex): boolean {
  return ix.projectOpen(d.projectCode, v.user.id);
}

/**
 * People around each document: named readers, designated authors of open revisions, authors Vigie designated for an
 * accepted change that waits to open the next one (`designated`; D-14: whoever « modifiera un document via une ECO »,
 * D-26), approvers of running workflows, project teams. Built from `q` (a transaction inside lib/lifecycle.ts), for
 * `scope` (AccessScope: everything without it); getAccessIndex() builds the user's own per request, reading only their
 * rows instead of every reader, open revision and function holder. `pending: false` leaves the waiting changes out:
 * whether their author may still draft the document must not rest on that very designation (lib/lifecycle.ts mayDraft).
 */
export async function buildAccessIndex(q: Q, { pending = true, users, docs: scoped }: { pending?: boolean } & AccessScope = {}) {
  const everything = !users && !scoped;
  const userSet = users ? new Set(users) : null;
  const docIds = [...new Set((scoped ?? []).map((d) => d.id))];
  const codes = [...new Set((scoped ?? []).flatMap((d) => (d.projectCode ? [d.projectCode] : [])))];
  const userIds = [...(userSet ?? [])];
  /**
   * The rows of the scope, as the conditions to read them by: none (everything), or `who` one of the users and `doc`
   * one of the documents, read apart so that each goes by its index rather than one scan for both.
   */
  const parts = (who: SQLWrapper, doc: SQLWrapper): (SQL | undefined)[] =>
    everything ? [undefined] : [...(userIds.length ? [among(who, userIds)] : []), ...(docIds.length ? [among(doc, docIds)] : [])];
  const each = async <T,>(conds: (SQL | undefined)[], read: (c: SQL | undefined) => Promise<T[]>): Promise<T[]> => (await Promise.all(conds.map(read))).flat();
  const running = sql`coalesce(${s.workflows.outcome}, '') = '' and ${s.workflows.step} < (select count(*) from ${s.workflowSteps} y where y.workflow_id = ${s.workflows.id})`;
  const [readers, revs, waiting, approvers, holders, projects, hr] = await Promise.all([
    each(parts(s.documentReaders.userId, s.documentReaders.docId), (c) => q.select({ docId: s.documentReaders.docId, userId: s.documentReaders.userId }).from(s.documentReaders).where(c)),
    each(parts(s.revisions.modifierId, s.revisions.docId), (c) => q.select({ docId: s.revisions.docId, modifierId: s.revisions.modifierId }).from(s.revisions)
      .where(and(inArray(s.revisions.status, [...OPEN_REVISION]), c))),
    pending
      ? each(parts(s.changeRequests.modifierId, s.changeRequests.docId), (c) => q.select({ docId: s.changeRequests.docId, modifierId: s.changeRequests.modifierId }).from(s.changeRequests)
        .where(and(eq(s.changeRequests.kind, 'modification'), eq(s.changeRequests.status, 'accepted'), c)))
      : [],
    // Running workflows only (no outcome, a step still to decide): finished or rejected ones open no draft to their
    // approvers, whoever holds their steps.
    each(parts(s.workflowSteps.assigneeId, s.workflows.docId), (c) => q.select({ docId: s.workflows.docId, assigneeId: s.workflowSteps.assigneeId }).from(s.workflowSteps)
      .innerJoin(s.workflows, eq(s.workflows.id, s.workflowSteps.workflowId))
      .where(and(running, c))),
    // Holders of functions scoped to a project (its team); the project managers below.
    each(everything ? [undefined] : [...(userIds.length ? [among(s.functionHolders.userId, userIds)] : []), ...(codes.length ? [among(s.functionHolders.scopeValue, codes)] : [])],
      (c) => q.select({ userId: s.functionHolders.userId, scopeValue: s.functionHolders.scopeValue }).from(s.functionHolders).where(and(isNotNull(s.functionHolders.scopeValue), c))),
    q.select({ code: s.projects.code, managerId: s.projects.managerId }).from(s.projects),
    // The HR readers of Cursus's highly confidential records (lib/records.ts): a handful of holders, read whole.
    q.select({ userId: s.functionHolders.userId }).from(s.functionHolders).where(eq(s.functionHolders.functionKey, HR_RECORD_READER)),
  ]);
  const confidential = await confidentialMembers(q, everything ? null : userIds);
  const hrReaders = new Set(hr.map((h) => h.userId));
  const add = (m: Map<string, Set<string>>, k: string, v: string | null) => { if (!v) return; if (!m.has(k)) m.set(k, new Set()); m.get(k)!.add(v); };
  const readersBy = new Map<string, Set<string>>(), modifiersBy = new Map<string, Set<string>>(), designatedBy = new Map<string, Set<string>>();
  const approversBy = new Map<string, Set<string>>(), teamBy = new Map<string, Set<string>>();
  readers.forEach((r) => add(readersBy, r.docId, r.userId));
  revs.forEach((r) => add(modifiersBy, r.docId, r.modifierId));
  waiting.forEach((r) => add(designatedBy, r.docId, r.modifierId));
  approvers.forEach((r) => add(approversBy, r.docId, r.assigneeId));
  projects.forEach((p) => add(teamBy, p.code, p.managerId));
  const projectCodes = new Set(projects.map((p) => p.code));
  holders.filter((h) => projectCodes.has(h.scopeValue!)).forEach((h) => add(teamBy, h.scopeValue!, h.userId));
  const docSet = new Set(docIds), codeSet = new Set(codes);
  const none = new Set<string>();
  const members = (m: Map<string, Set<string>>, key: string, inScope: boolean, what: string): Who =>
    new Members(m.get(key) ?? none, everything || inScope, userSet, `${what} of ${key}`);
  return {
    /**
     * May `userId` see anything of the documents of this project (D-33)? Yes unless Keystone made it confidential and the
     * person is neither on its team (projectMembersSql) nor Keystone's portfolio director. Asked about a person outside the scope, it throws (Members).
     */
    projectOpen: (projectCode: string | null, userId: string): boolean => {
      if (!projectCode || !confidential.has(projectCode)) return true;
      if (!everything && !userSet!.has(userId)) throw new Error(`access index: team of ${projectCode}, ${userId} is outside its scope`);
      return confidential.get(projectCode)!.has(userId);
    },
    readers: (docId: string) => members(readersBy, docId, docSet.has(docId), 'named readers'),
    modifiers: (docId: string) => members(modifiersBy, docId, docSet.has(docId), 'designated authors'),
    designated: (docId: string) => members(designatedBy, docId, docSet.has(docId), 'authors of a waiting change'),
    approvers: (docId: string) => members(approversBy, docId, docSet.has(docId), 'approvers'),
    // The projects table is read whole (a handful of rows): a manager is always known.
    /** Holds the function of the HR readers of Cursus's highly confidential records (lib/records.ts HR_RECORD_READER). */
    hrReader: (userId: string): boolean => hrReaders.has(userId),
    team: (projectCode: string | null): Who => (projectCode ? members(teamBy, projectCode, codeSet.has(projectCode), 'project team') : new Members(none, true, null, 'no project')),
  };
}
export type AccessIndex = Awaited<ReturnType<typeof buildAccessIndex>>;

/**
 * The access index of `v` (the user, or another person: a designated author, the account of an import), per request:
 * their own rows only (AccessScope `users`), enough for every rule of this file about them, on any document.
 */
export function getAccessIndex(v: Pick<Viewer, 'user'>): Promise<AccessIndex> {
  return accessIndexOf(v.user.id);
}
const accessIndexOf = cache(async (userId: string) => buildAccessIndex(await getDb(), { users: [userId] }));

/**
 * Owner, designated author (of the open revision, or of an accepted change waiting for it, D-26), current approvers and
 * records managers: they see drafts and working versions (D-14).
 */
export function inDraftingCircle(ctx: Viewer, d: AccessDoc, ix: AccessIndex): boolean {
  if (!projectOpenTo(ctx, d, ix)) return false;
  return mayWorkOnDraft(ctx, d, ix) || ix.designated(d.id).has(ctx.user.id);
}

/**
 * Who may add working versions to the revision being drafted and send it for approval: the drafting circle, except the
 * author Vigie designated for a change waiting for that revision. He sees it (D-14) but writes the next one; taking
 * his change into the open revision is a graft, which is chosen on the record (D-26, lib/actions.ts graftChange).
 */
export function mayWorkOnDraft(ctx: Viewer, d: AccessDoc, ix: AccessIndex): boolean {
  const me = ctx.user.id;
  if (!projectOpenTo(ctx, d, ix)) return false;
  return ctx.seesAll || d.ownerId === me || ix.modifiers(d.id).has(me) || ix.approvers(d.id).has(me);
}

/** Named readers count for confidential and highly confidential documents only. */
export function readersApply(conf: string): boolean {
  return conf === 'confidentiel' || conf === 'tres_confidentiel';
}

/**
 * Can the user see the document at all (its revision in force, or its drafts if they belong to the drafting circle)?
 * Outside the drafting circle, the "read" permission of the matrix is required as well.
 */
export function canRead(ctx: Viewer, d: AccessDoc, ix: AccessIndex): boolean {
  // A document of a confidential Keystone project: its team only, whoever else (D-33); then the rules below.
  if (!projectOpenTo(ctx, d, ix)) return false;
  // A highly confidential record of Cursus: its HR readers and named readers only, records managers included (D-32).
  if (isRestrictedRecord(d)) return ctx.can('read') && (ix.hrReader(ctx.user.id) || ix.readers(d.id).has(ctx.user.id));
  if (inDraftingCircle(ctx, d, ix)) return true;
  if (!ctx.can('read')) return false;
  const me = ctx.user.id;
  // A document that never entered into force is a draft: only its drafting circle sees it.
  if (!d.revInForce) return false;
  switch (d.conf as Conf) {
    case 'public':
    case 'restreint':
    case 'interne':
      return true;
    case 'confidentiel':
      return ctx.user.department === d.department || ix.team(d.projectCode).has(me) || ix.readers(d.id).has(me);
    case 'tres_confidentiel':
      return ix.readers(d.id).has(me);
    default:
      return false;
  }
}

// ── The same rules in SQL ───────────────────────────────────────────────
// Conditions on the row of `documents` of the query they go in (not aliased), so that lists, counts and pages are
// filtered by the database (lib/queries.ts searchDocs, explorerDocs, auditPage) instead of loading every document.
// Each subquery is uncorrelated: Postgres computes it once per query. The functions above stay the reference:
// tests/integration/access-sql.test.ts and seed-sql.test.ts check, person by person and role by role, that both
// select the same documents.

const docs = s.documents;
/** A text column JavaScript reads as true: neither null nor empty. */
const filled = (c: SQLWrapper) => sql`coalesce(${c}, '') <> ''`;

/** inDraftingCircle as an SQL condition: never null, so that it may be negated. */
export function draftingCircleSql(v: Viewer): SQL {
  const gate = projectGateSql(v);
  if (v.seesAll) return gate;
  const me = v.user.id;
  return sql`${gate} and (${docs.ownerId} = ${me}
    or ${docs.id} in (select r.doc_id from revisions r where r.status in (${sql.join(OPEN_REVISION.map((x) => sql`${x}`), sql`, `)}) and r.modifier_id = ${me})
    or ${docs.id} in (select w.doc_id from workflows w join workflow_steps x on x.workflow_id = w.id
      where coalesce(w.outcome, '') = '' and x.assignee_id = ${me} and w.step < (select count(*) from workflow_steps y where y.workflow_id = w.id))
    or ${docs.id} in (select c.doc_id from change_requests c where c.kind = 'modification' and c.status = 'accepted' and c.modifier_id = ${me}))`;
}

/**
 * canRead as an SQL condition, never null. `circle`: draftingCircleSql(v), or a column already holding it. A project
 * team is the project's manager and whoever holds a function scoped to the project (buildAccessIndex).
 */
export function readableSql(v: Viewer, circle: SQL = draftingCircleSql(v)): SQL {
  return sql`(${projectGateSql(v)} and (case when ${restrictedSql} then ${recordReaderSql(v)} else ${readableBaseSql(v, circle)} end))`;
}

/**
 * projectOpenTo as an SQL condition on the row of `documents`, never null (D-33): no project, a project that is not
 * confidential, or one whose team the viewer is on, or any for Keystone's portfolio director. Every query listing, counting or exporting documents for a person
 * goes through readableSql or draftingCircleSql, which carry it; a query that shortcuts them for a records manager
 * (`seesAll`) puts it in itself.
 */
export function projectGateSql(v: Pick<Viewer, 'user'>): SQL {
  return sql`(${docs.projectCode} is null or ${docs.projectCode} not in (${closedProjectsSql(v.user.id)}))`;
}

/** A highly confidential record of Cursus (lib/records.ts isRestrictedRecord), as an SQL condition. */
const restrictedSql = sql`(${docs.ownerId} = ${CURSUS_ACTOR} and ${docs.conf} = 'tres_confidentiel')`;

/** Who reads such a record, as canRead says: its HR readers and named readers, whoever `v` is (records managers too). */
function recordReaderSql(v: Viewer): SQL {
  if (!v.can('read')) return sql`false`;
  const me = v.user.id;
  return sql`(${me} in (select h.user_id from function_holders h where h.function_key = ${HR_RECORD_READER})
    or ${docs.id} in (select r.doc_id from document_readers r where r.user_id = ${me}))`;
}

function readableBaseSql(v: Viewer, circle: SQL): SQL {
  if (v.seesAll) return sql`true`;
  if (!v.can('read')) return circle;
  const me = v.user.id;
  const named = sql`${docs.id} in (select r.doc_id from document_readers r where r.user_id = ${me})`;
  const team = sql`${docs.projectCode} in (select p.code from projects p
    where p.manager_id = ${me} or p.code in (select h.scope_value from function_holders h where h.user_id = ${me} and h.scope_value is not null))`;
  const department = v.user.department ? sql`${docs.department} = ${v.user.department} or ` : sql``;
  return sql`coalesce(${circle} or (${filled(docs.revInForce)} and (
    ${docs.conf} in ('public', 'restreint', 'interne')
    or (${docs.conf} = 'confidentiel' and (${department}${team} or ${named}))
    or (${docs.conf} = 'tres_confidentiel' and ${named})
  )), false)`;
}

/** A template offered by "Nouveau depuis un modèle" and accepted by createDocument: FRM in force, active, visible. */
export function isUsableTemplate(ctx: Viewer, d: AccessDoc & { typeCode: string }, ix: AccessIndex): boolean {
  return d.typeCode === TEMPLATE_TYPE && !!d.revInForce && d.state === 'active' && canRead(ctx, d, ix);
}

/** Outside the drafting circle, only the final file of the revision in force is served or listed (§5). */
export function readerMaySeeVersion(circle: boolean, revStatus: string, isFinal: boolean): boolean {
  return circle || (revStatus === 'in_force' && isFinal);
}

/**
 * May the browser keep the file it is shown, to ask again with its ETag rather than download it at every page of the
 * viewer? Only the final file of the revision in force below Confidentiel, which every reader of the document gets. Kept
 * copies are revalidated at each use (Cache-Control: no-cache), so access is checked again, but a browser's history may
 * show one again without asking: a draft (D-14) and a confidential or highly confidential file are never kept (no-store).
 */
export function browserMayKeep(revStatus: string, isFinal: boolean, conf: string): boolean {
  return readerMaySeeVersion(false, revStatus, isFinal) && !readersApply(conf);
}

/**
 * Who may look for files no working version points to and remove them (lib/orphans.ts): a records manager with access
 * to Administration. The stored names carry IDs and versions of drafts (`PRO-ING-0007_A.2.docx`), which only records
 * managers see whole (D-14).
 */
export function mayCleanStorage(ctx: Pick<Ctx, 'seesAll' | 'screens'>): boolean {
  return ctx.seesAll && ctx.screens.admin;
}

/**
 * Who may back up the database and files from Administration, and see the list of archives (lib/backup.ts): a records
 * manager with access to Administration. An archive holds every document, drafts included, and its manifest names the
 * stored files, whose names carry IDs and versions of drafts (D-14). Restoring is a command, run on the server.
 */
export function mayBackUp(ctx: Pick<Ctx, 'seesAll' | 'screens'>): boolean {
  return ctx.seesAll && ctx.screens.admin;
}

/**
 * Who may check the stored files against their SHA-256 from Administration (lib/integrity.ts) and read what the checks
 * found: a records manager with access to Administration. A check names the working versions it found altered or
 * missing, drafts included (D-14).
 */
export function mayCheckIntegrity(ctx: Pick<Ctx, 'seesAll' | 'screens'>): boolean {
  return ctx.seesAll && ctx.screens.admin;
}

/**
 * Who may download the full export (lib/full-export.ts, GET /api/export/full): a records manager with access to
 * Administration, as for a backup. The archive holds every document, drafts and confidential ones included, every
 * file and the whole journal, without any filter (D-14): it is an administration export, journaled at its start and end.
 */
export function mayExportAll(ctx: Pick<Ctx, 'seesAll' | 'screens'>): boolean {
  return ctx.seesAll && ctx.screens.admin;
}

/**
 * Who may hand a person's holdings to a replacement (Administration › Reprise, lib/transfer.ts): a records manager with
 * access to Administration. The simulation names every document the person holds, drafts and confidential ones
 * included (D-14), and the transfer reaches documents locked against everyone else.
 */
export function mayTransferHoldings(ctx: Pick<Ctx, 'seesAll' | 'screens'>): boolean {
  return ctx.seesAll && ctx.screens.admin;
}

/**
 * Who may hand the current step of a circuit to someone else without holding it (a step left with an absent person): a
 * records manager with access to Validations. The step's holder delegates it himself (delegateStep).
 */
export function mayReassignStep(ctx: Pick<Ctx, 'seesAll' | 'screens'>): boolean {
  return ctx.seesAll && ctx.screens.workflow;
}

/**
 * Revisions every reader of the document sees: the one in force and those it replaced. A draft, a revision under review
 * or waiting for its effective date, and a cancelled one belong to the drafting circle (D-14): outside it, they do not
 * exist, nor do their workflows, comments, designated author or change order.
 */
export function readerMaySeeRevision(circle: boolean, revStatus: string | null | undefined): boolean {
  return circle || revStatus === 'in_force' || revStatus === 'superseded';
}

/**
 * May the user have the approval record of a revision (lib/approval.ts, « fiche de visa »)? Only once it was approved,
 * and only if they see it (readerMaySeeRevision): outside the drafting circle, the revision in force and those it
 * replaced (D-14). Reading the document itself (canRead) is checked apart.
 */
export function mayGetApprovalRecord(circle: boolean, rev: { status: string; approvedAt: string | null }): boolean {
  return !!rev.approvedAt && readerMaySeeRevision(circle, rev.status);
}

/**
 * Does the user follow a circuit: records managers follow every one, others the ones they take part in, as its
 * requester or the holder of one of its steps (after any delegation)? Only they open it in /validations (listWorkflows
 * `visible`, which also needs the document and the revision to be readable), comment on it, and read on the approval
 * record the text of its comments and who held the steps never decided. Whether they may read the document and see the
 * revision is checked apart.
 */
export function followsCircuit(ctx: Viewer, w: { requesterId: string }, steps: readonly { assigneeId: string }[]): boolean {
  return ctx.seesAll || w.requesterId === ctx.user.id || steps.some((x) => x.assigneeId === ctx.user.id);
}

/**
 * Does a reader see the change order and designated author of a change request (D-14)? Outside the drafting circle,
 * only once the revision carrying the change (the one it opened, or the open one it was grafted onto, D-26) is in force
 * or superseded; never while an accepted change waits to apply, which would tell a revision is open or about to open.
 */
export function readerMaySeeChange(circle: boolean, r: { kind: string; status: string; revisionId: number | null }, revStatus: string | null | undefined): boolean {
  if (circle) return true;
  if (r.kind === 'modification' && r.status === 'accepted') return false;
  return r.revisionId == null || readerMaySeeRevision(false, revStatus);
}

/**
 * A change request as a reader of its document sees it (D-14). When readerMaySeeChange says no, it names neither its
 * change order, its designated author nor its revision. A change grafted onto a revision the reader does not see (`rev`
 * carries another change order: the change did not open it, D-26) also keeps the status it had before the graft,
 * « Acceptée », while that revision is open: turning « Appliquée » with nothing entering into force would tell that a
 * hidden revision took it up. Once that revision is cancelled (an accepted withdrawal), the change will never apply:
 * it shows « Appliquée », like the change that opened the revision, rather than wait for good.
 * A change shown « Appliquée » while its revision is hidden also loses its decision date: applied at once, that date is
 * when the hidden revision opened, and the journal entry recording it follows that revision (readerMaySeeEntry). The
 * acceptance date of a change shown « Acceptée » stays: its journal entry concerns the document and is shown.
 */
export function changeAsSeen<R extends { id: string; kind: string; status: string; ecoRef: string | null; modifierId: string | null; revisionId: number | null; decidedAt: string | null }>(
  circle: boolean,
  r: R,
  rev: { status: string; changeRef: string | null } | null | undefined,
): R {
  if (readerMaySeeChange(circle, r, rev?.status)) return r;
  const grafted = r.kind === 'modification' && r.status === 'implemented' && !!rev && isOpenRevision(rev.status) && rev.changeRef !== (r.ecoRef ?? r.id);
  const masked = { ...r, ecoRef: null, modifierId: null, revisionId: null };
  return grafted ? { ...masked, status: 'accepted' } : r.status === 'implemented' ? { ...masked, decidedAt: null } : masked;
}

/**
 * The revision open on a document as its record shows it (D-14, D-26). `open`: told to whoever asks for a change now
 * (what an acceptance would do). `wait`: the revision an accepted change waits for (`awaiting`, as listChangeRequests
 * gives it), who writes it, and whether the user may graft the change onto it instead: 'yes' for a records manager or
 * the author of that revision (its designated modifier, else the owner; lib/actions.ts graftChange) while it is drafted,
 * 'reserved' for anyone else, 'in_review' or 'approved' when it can only wait. A lock or a missing permission is the
 * record's to add. Outside the drafting circle no revision is open: neither is given.
 */
export type OpenRevisionView = {
  open: { letter: string; status: OpenStatus } | null;
  wait: { letter: string; author: string; graft: 'yes' | 'reserved' | Exclude<OpenStatus, 'draft'> } | null;
};

export function openRevisionView(
  circle: boolean,
  viewer: Pick<Viewer, 'user' | 'seesAll'>,
  ownerId: string,
  working: { letter: string; status: string; modifierId: string | null } | null | undefined,
  awaiting: { kind: string; status: string } | null | undefined,
): OpenRevisionView {
  const status = working?.status;
  if (!circle || !working || !isOpenRevision(status)) return { open: null, wait: null };
  const open = { letter: working.letter, status };
  if (awaiting?.kind !== 'modification' || awaiting.status !== 'accepted') return { open, wait: null };
  const author = working.modifierId ?? ownerId;
  const graft = status !== 'draft' ? status : viewer.seesAll || author === viewer.user.id ? 'yes' : 'reserved';
  return { open, wait: { letter: working.letter, author, graft } };
}

/**
 * What a revision being drafted expects from `userId` (G19), or null. Sent back to drafting by its last circuit
 * (`sentBack`, with the author of its drafting step and how the circuit ended): 'rejected' or 'recalled', for that
 * author, the designated modifier and the owner. Never submitted: 'eco' for the modifier an ECO designated (possibly
 * the owner); 'draft' for the owner otherwise, also when an ECO designated someone else to write it (the owner may still
 * send it for approval, mayWorkOnDraft). Whether the user may still work on it (mayWorkOnDraft, permissions, lock) is
 * checked apart.
 */
export function draftTodo(
  userId: string,
  rev: { modifierId: string | null },
  ownerId: string,
  sentBack: { authorId: string; outcome: 'rejected' | 'recalled' } | null,
): 'rejected' | 'recalled' | 'eco' | 'draft' | null {
  if (sentBack) return [sentBack.authorId, rev.modifierId, ownerId].includes(userId) ? sentBack.outcome : null;
  if (rev.modifierId === userId) return 'eco';
  return ownerId === userId ? 'draft' : null;
}

/**
 * May the user recall a running circuit (docs/modele-cible.md §6)? Its requester or a records manager, with the edit
 * permission that sent it for approval (lib/actions.ts requestValidation) and while they may work on the draft, as long
 * as it runs: the last approval ends it. The lock of the document is checked apart.
 */
export function mayRecall(ctx: Viewer, w: { requesterId: string; outcome: string | null }, d: AccessDoc, ix: AccessIndex): boolean {
  if (w.outcome || !ctx.can('edit')) return false;
  return (ctx.seesAll || w.requesterId === ctx.user.id) && mayWorkOnDraft(ctx, d, ix);
}

/**
 * Is the user the one to act on a review or expiry date of the document (G19)? Its owner, who may update the record
 * (lib/actions.ts updateMeta), record its review (recordReview) or ask for a change; its process owner, who may record
 * the review of a revision in force (mayRecordReview) and, for an expiry, only ask for a change (requestChange: a
 * revision in force, no request pending). Records managers follow every date in Archivage. The edit permission, the
 * lock and access to the document are checked apart.
 */
export function deadlineActor(userId: string, d: { ownerId: string; processOwnerId: string | null; revInForce: string | null }, kind: 'review' | 'expiry', changePending: boolean): boolean {
  if (d.ownerId === userId) return true;
  if (d.processOwnerId !== userId || !d.revInForce) return false;
  return kind === 'review' || !changePending;
}

/**
 * May the user record the periodic review of a document (lib/actions.ts recordReview)? Its owner, its process owner and
 * records managers, with the edit permission. Access to the document, its lock and its revision in force are checked
 * apart.
 */
export function mayRecordReview(ctx: Viewer, d: { ownerId: string; processOwnerId: string | null }): boolean {
  if (!ctx.can('edit')) return false;
  return ctx.seesAll || d.ownerId === ctx.user.id || d.processOwnerId === ctx.user.id;
}

/**
 * May the user manage retention (D-20): set a document's retention class, enter the date of its trigger event on any
 * document it reads, archive, freeze. The archive permission with the Archivage screen, as archiveDocuments.
 */
export function mayManageRetention(ctx: Pick<Ctx, 'can' | 'screens'>): boolean {
  return ctx.can('archive') && ctx.screens.retention;
}

/**
 * May the user enter the date of the event a document's retention counts from (lib/actions.ts setRetentionEvent)? Its
 * owner with the edit permission, while the record is editable (neither archived, obsolete nor frozen), or whoever
 * manages retention, on any record but a frozen one. Access to the document and the legal hold are checked apart.
 */
export function maySetRetentionEvent(ctx: Viewer & Pick<Ctx, 'screens'>, d: { ownerId: string; state: string; legalHold: boolean }): boolean {
  if (mayManageRetention(ctx)) return true;
  return ctx.can('edit') && d.ownerId === ctx.user.id && d.state === 'active' && !d.legalHold;
}

/**
 * May the user set the types a template is meant for (lib/actions.ts setTemplateTypes)? Only on a template (type FRM),
 * by its owner or a records manager, with the edit permission. Access to the document and its lock are checked apart.
 */
export function mayLinkTemplate(ctx: Viewer, d: { ownerId: string; typeCode: string }): boolean {
  if (d.typeCode !== TEMPLATE_TYPE || !ctx.can('edit')) return false;
  return ctx.seesAll || d.ownerId === ctx.user.id;
}

/**
 * May the user add or remove the links of this document (lib/actions.ts addDocLink, removeDocLink)? Its owner and
 * records managers, with the edit permission; a link needs it on both its documents, since it shows on both records.
 * Access to both and their legal hold are checked apart; an obsolete or archived document keeps receiving links, which
 * tell its readers where to go.
 */
export function mayEditLinks(ctx: Viewer, d: { ownerId: string }): boolean {
  return ctx.can('edit') && (ctx.seesAll || d.ownerId === ctx.user.id);
}

/**
 * Consultations (lib/lifecycle.ts journalConsultation): a record opened, a file shown in the preview. Left out of the
 * activity feeds and of the record's activity, which they would drown; the Journal tab and the record list them apart.
 */
export const CONSULT_ACTIONS = ['consult', 'view'] as const;

/**
 * Journal actions that only ever concern one revision (working versions, circuits, their recall and their comments,
 * entry into force, files, a change grafted onto the revision being drafted, the approval record issued for it, the
 * modification taken, released or abandoned (O-12), and
 * consultations: a record opened is tied to the revision in force, else the last superseded, else the latest).
 */
const REVISION_ACTIONS = new Set(['upload', 'working', 'import', 'reclass', 'request', 'approve', 'sign', 'reject', 'recall', 'delegate', 'reassign', 'comment', 'in_force', 'download', 'graft', 'visa', 'mod_take', 'mod_release', 'mod_force', 'mod_cancel', ...CONSULT_ACTIONS]);

/**
 * Journal entries outside the drafting circle (D-14). An entry about a revision records it (audit_log.revision_id) and
 * follows it: shown once that revision is in force or superseded (readerMaySeeRevision), hidden while it is drafted,
 * reviewed, waiting for its effective date, or after it was cancelled. An entry without a revision concerns the document
 * as a whole (metadata, readers, change requests and their refusal, withdrawal, hold, archiving) and is shown, unless
 * its action only ever concerns a revision: the revision is then unknown, and the entry stays hidden.
 * `revStatus` is the status of the entry's revision, undefined when that revision cannot be found.
 */
export function readerMaySeeEntry(circle: boolean, e: { action: string; revisionId: number | null }, revStatus: string | undefined): boolean {
  if (circle) return true;
  if (e.revisionId == null) return !REVISION_ACTIONS.has(e.action);
  return readerMaySeeRevision(false, revStatus);
}

// ── Saved searches ──────────────────────────────────────────────────────

type SavedSearchScope = { scope: string; ownerId: string; department: string | null };

/**
 * May the user share searches with a department or the whole group, and delete shared ones? Records managers and
 * whoever holds the admin permission.
 */
export function mayShareSearches(ctx: Viewer): boolean {
  return ctx.seesAll || ctx.can('admin');
}

/** May the user save a search with this scope? A personal one with the read permission; a shared one, mayShareSearches. */
export function maySaveSearch(ctx: Viewer, scope: string): boolean {
  if (!ctx.can('read')) return false;
  if (scope === 'personal') return true;
  return (scope === 'department' || scope === 'group') && mayShareSearches(ctx);
}

/**
 * Saved searches the user sees: their own personal ones, those shared with their department and those shared with the
 * whole group. Those who share also see the searches shared with other departments, to manage them. A saved search
 * holds criteria only: the documents it finds are always filtered by canRead.
 */
export function seesSavedSearch(ctx: Viewer, x: SavedSearchScope): boolean {
  if (x.scope === 'personal') return x.ownerId === ctx.user.id;
  if (x.scope === 'department') return (!!x.department && x.department === ctx.user.department) || mayShareSearches(ctx);
  return x.scope === 'group';
}

/**
 * seesSavedSearch as an SQL condition on saved_searches, so that a listing never loads other people's personal searches.
 * tests/integration/saved-searches.test.ts checks that both rules agree.
 */
export function savedSearchesSeenBy(ctx: Viewer): SQL {
  const x = s.savedSearches;
  const dept = mayShareSearches(ctx)
    ? eq(x.scope, 'department')
    : ctx.user.department ? and(eq(x.scope, 'department'), eq(x.department, ctx.user.department)) : undefined;
  return or(eq(x.scope, 'group'), and(eq(x.scope, 'personal'), eq(x.ownerId, ctx.user.id)), dept)!;
}

/** May the user delete a saved search? Their own personal ones; shared ones, mayShareSearches. */
export function mayDeleteSearch(ctx: Viewer, x: SavedSearchScope): boolean {
  if (x.scope === 'personal') return x.ownerId === ctx.user.id;
  return seesSavedSearch(ctx, x) && mayShareSearches(ctx);
}
