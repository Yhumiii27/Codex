'use server';

import { createHmac, randomBytes } from 'node:crypto';
import { and, asc, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { cookies } from 'next/headers';
import { refresh as refreshPage } from 'next/cache';
import { getDb, schema as s } from '@/db';
import type { Attachment, AuditChange, AuditValue, Conf, Origin, SearchScope } from '@/db/schema';
import { buildAccessIndex, canRead, followsCircuit, getAccessIndex, inDraftingCircle, isUsableTemplate, mayBackUp, mayCheckIntegrity, mayCleanStorage, mayDeleteSearch, mayEditLinks, mayLinkTemplate, mayManageRetention, mayReassignStep, mayRecall, mayRecordReview, maySaveSearch, maySetRetentionEvent, mayWorkOnDraft, readerMaySeeRevision, readersApply, mayTransferHoldings, seesSavedSearch } from './access';
import { idMatches, nextDocId, nextWorkflowId, TEMPLATE_TYPE } from './codification';
import { changeAuthor, seenVersion, seenWorkingBase, staleText, workingIssue, workingStaleText, type WorkingBase } from './concurrency';
import { backUpNow, restoreFilesNow } from './backup';
import { checkFilesNow } from './integrity';
import { COOKIE_LANG, COOKIE_ROLE, COOKIE_USER, getCtx, type Ctx } from './context';
import { authMode } from '@/server/integrations/clavis/rules';
import { addDays, fmtDate, fmtDateTime, fmtSize, loc, localized, nowStamp, parisStamp, parseIsoDay, todayIso } from './format';
import { ATTACHMENTS, CONF_LEVELS, ENFORCED_PERMS, MATRIX_ROLE, MATRIX_ROLES, ORIGINS, PERMS, SEARCH_SCOPES, SIM_ROLES, SIMULATED_MATRIX_ROLES, type Perm } from './i18n';
import { addLink, applyChangeDecision, applyPendingDecision, approverCheck, approveRevision, audit, circuitExclusions, catchUpEffectiveDates, journalConsultation, journalLink, linkBetween, lockDoc, lockDocs, lockOf, refreshHeadline, type ModifierSwap, type Tx } from './lifecycle';
import { isRecordType } from './records';
import { holdActions, holdIssue, holdIssueText, HOLD_REASON_MAX, modificationInProgressText } from './modification';
import { changes, entryChanges, familyJournal, functionJournal, retentionValue, typeJournal } from './journal-values';
import { isLinkRel, linkIssue, otherEnd, replacementIssue, storedLink } from './links';
import { logger, traceAction } from './log';
import { republishTasks } from './published-tasks';
import { limitWrite } from './ratelimit';
import { decisionWaitL, offeredTerms, orgUsage, registryUsage, sameFiles } from './queries';
import { dateIssues, dateIssueText, effectIssue, issueFrom, latestEffect, type DateIssue } from './dates';
import { cleanFeatured } from './departments';
import { inUse, isOrgKind, lastActiveIssue, orgLabels, parseOrgForm, type OrgKind } from './org-rules';
import { fileIssueReason, fileIssueText, fileRules } from './filetypes';
import { MAX_PER_RUN, purgeOrphans } from './orphans';
import { renameProvisional } from './provisional';
import {
  builtInScopeIssue, builtInTypeIssue, departmentCodeIssue, keyIssue, outsideType, parseFamilyForm, parseFunctionForm, parseProgramForm, parseRetentionRule, parseTypeForm, programCodeIssue, PROJECT_MANAGER_FUNCTIONS,
  SUBTYPE_MAX, SUBTYPES_MAX, typeCodeIssue, type CodeSpace, type FormIssue, type ProgramValues, type TypeValues,
} from './registry-rules';
import { isEventTrigger, parseEventDate, sameRule } from './retention';
import { nextReviewDate } from './review';
import { beyondBounds, cleanCriteria, hasCriteria, type SearchInput } from './search';
import { discardFile, FileRejectedError, fileColumns, nameStoredFile, readStored, renameDocFiles, sha256Of, stageFile, stageUpload, type StagedFile } from './storage';
import { submitChange, VigieError, vigieSimulated } from '@/server/integrations/vigie';
import { confirmTransfer } from './transfer';
import { addTerms, documentsWith, loadTerms, readTerms, termById, VOCAB_TABLE } from './vocab';
import { canonicalSubtype, cleanTerm, docLang, isVocabKind, termKeys, termNameIssue, VOCAB_MAX, vocabKey, type VocabKind } from './vocab-rules';
import { msg } from '@/i18n';
import { CHANGE_DECISION_ERROR_LABEL, EVENT_DATE_ISSUE_LABEL, LINK_ISSUE_LABEL, LOCK_LABEL, NEXT_REVIEW_ERROR_LABEL, PERM_LABEL, TERM_ISSUE_LABEL, labelOf } from '@/i18n/labels';

/**
 * `field`: the form field the error is about, when the dialog can show it there. `stale`: the view the request came
 * from is out of date (lib/concurrency.ts): the dialog offers to reload the record. `confirm`: what to send back to
 * confirm what the error announced, and only that (updateType). `warning`: done, with something the user should know (a
 * file identical to one already filed), shown longer than a message.
 */
export type ActionResult = { ok: true; href?: string; message?: string; warning?: string } | { ok: false; error: string; field?: string; stale?: true; confirm?: string };

type DocRow = typeof s.documents.$inferSelect;

const log = logger('action');

const YEAR = 60 * 60 * 24 * 365;
const str = (fd: FormData, k: string) => String(fd.get(k) ?? '').trim();
const opt = (fd: FormData, k: string) => str(fd, k) || null;
const dedupe = (xs: string[]) => [...new Set(xs)];
const docHref = (id: string, tab?: string) => `/documents/${encodeURIComponent(id)}${tab ? `?tab=${tab}` : ''}`;

function fail(ctx: Ctx, key: string = msg('Something went wrong'), extra?: string): ActionResult {
  return { ok: false, error: extra ? `${ctx.tr(key)} : ${extra}` : ctx.tr(key) };
}

/** A date that breaks a rule of lib/dates.ts, with the field to correct. */
function dateFail(ctx: Ctx, issue: DateIssue): ActionResult {
  return { ok: false, error: dateIssueText(ctx.tr, ctx.lang, issue), field: issue.field === 'effective' ? 'effectiveAt' : issue.field };
}

function denied(ctx: Ctx, perm: Perm): ActionResult {
  return { ok: false, error: `${ctx.tr('Permission required')} : ${labelOf(ctx.tr, PERM_LABEL, perm)}` };
}

/**
 * Every action that writes counts against its user's budget (CODEX_RATE_WRITES, lib/ratelimit.ts) before its own
 * checks: beyond it, the refusal to show, and the action does nothing. Each write action runs through traceAction
 * (lib/log.ts), which logs its name, outcome and duration.
 */
function throttled(ctx: Ctx): ActionResult | null {
  const wait = limitWrite(ctx.user.id);
  if (!wait) return null;
  log.warn('write rate limited', { user: ctx.user.id, retryAfter: wait });
  return { ok: false, error: ctx.tr('Too many requests in a short time: try again in {n} s.').replace('{n}', String(wait)) };
}

/**
 * The non-blocking warning of an upload whose file is identical (same SHA-256) to one already filed: the documents the
 * user may have that file of (queries.ts sameFiles, D-14), else nothing. A failure of the lookup never fails the upload.
 */
async function duplicateWarning(ctx: Ctx, sha256: string): Promise<string | undefined> {
  try {
    const same = await sameFiles(ctx, sha256);
    if (!same.length) return undefined;
    const quote = (x: string) => (ctx.lang === 'fr' ? `« ${x} »` : `“${x}”`);
    return ctx.tr('Uploaded. Same file as the one of {docs}: check that it is not a duplicate.').replace('{docs}', same.map((x) => `${x.docId} ${x.label} ${quote(x.title)}`).join(', '));
  } catch (err) {
    log.warn('duplicate check failed', { err });
    return undefined;
  }
}

/**
 * The refusal of a file stopped on its way in (lib/storage.ts stageFile: format, size, virus scan), in the user's
 * language; any other error (a store out of reach) is thrown again. `template`: the file is the copy of this template,
 * which the user did not choose: the refusal names it and says who can replace it.
 */
function refusedFile(ctx: Ctx, err: unknown, template?: string): ActionResult {
  if (!(err instanceof FileRejectedError)) throw err;
  const r = err.rejection;
  const { tr, lang } = ctx;
  if (r.code === 'scan_failed') return { ok: false, error: tr('Upload refused: the virus scan could not be run. Try again later or tell the administrator.') };
  if (r.code === 'scan_too_large') return { ok: false, error: tr('File refused: it is beyond the limits of the virus scan (size or nested content), which could not examine it. It was not stored; sending it again will change nothing. Tell the administrator: clamd’s limits (StreamMaxLength, MaxFileSize, MaxScanSize) need raising.') };
  if (template) {
    const reason = r.code === 'infected' ? tr('the virus scan found “{threat}”').replace('{threat}', r.threat) : fileIssueReason(tr, lang, r);
    return { ok: false, error: tr('The file of template {id} is no longer accepted ({reason}): its owner must upload a new version of it.').replace('{id}', template).replace('{reason}', reason) };
  }
  return { ok: false, error: r.code === 'infected' ? tr('File refused: the virus scan found “{threat}”. It was not stored.').replace('{threat}', r.threat) : fileIssueText(tr, lang, r, fileRules(process.env)) };
}

function uploadedFile(fd: FormData, key = 'file'): File | null {
  const f = fd.get(key);
  return f instanceof File && f.size > 0 ? f : null;
}

async function workingRevision(tx: Tx, docId: string) {
  const revs = await tx.select().from(s.revisions).where(eq(s.revisions.docId, docId)).orderBy(desc(s.revisions.id));
  return revs.find((r) => r.status === 'draft' || r.status === 'in_review' || r.status === 'approved') ?? null;
}

async function activeWorkflow(tx: Tx, docId: string) {
  const wfs = await tx.select().from(s.workflows).where(eq(s.workflows.docId, docId));
  return wfs.find((w) => !w.outcome) ?? null;
}

/** When a modification was taken, as the record shows it (Paris time). */
function heldSinceL(ctx: Ctx, at: string | null): string {
  return at ? fmtDateTime(parisStamp(at), ctx.lang) : '—';
}

/**
 * The refusal of an upload or an approval request by someone who does not hold the modification in progress (O-12,
 * lib/modification.ts): only its holder files the file back and starts the circuit, records managers included. Null
 * for its holder.
 */
function notHolder(ctx: Ctx, rev: { holderId: string | null; heldSince: string | null }): string | null {
  const issue = holdIssue(ctx.user.id, rev);
  return issue ? holdIssueText(ctx.tr, issue, rev.holderId ? ctx.userName(rev.holderId) : null, heldSinceL(ctx, rev.heldSince)) : null;
}

// ── Concurrent changes (lib/concurrency.ts) ──────────────────────────────

/**
 * Who made the last change of a document's record: the author of the journal entries written in the transaction that
 * last changed its row (the row's xmin; the database skips an update that changes nothing, src/db/index.ts), chosen by
 * lib/concurrency.ts changeAuthor. Null when that change wrote no entry. Only for the drafting circle, who reads every
 * entry (D-14): the actions that refuse an outdated view are reserved to it.
 */
async function lastChangedBy(tx: Tx, ctx: Ctx, docId: string): Promise<string | null> {
  const entries = await tx.select({ userId: s.auditLog.userId, docId: s.auditLog.docId }).from(s.auditLog)
    .innerJoin(s.documents, and(eq(s.documents.id, docId), sql`${s.auditLog}.xmin = ${s.documents}.xmin`))
    .orderBy(desc(s.auditLog.id));
  return changeAuthor(entries, docId, (u) => !!ctx.users.get(u)?.isSystem);
}

/** Refusal of a write from an outdated view: nothing written, the dialog offers to reload the record. */
function stale(ctx: Ctx, who: string | null): ActionResult {
  return { ok: false, error: staleText(ctx.tr, who ? ctx.userName(who) : null), stale: true };
}

/**
 * A request about a document under an ID it no longer has: reclassified since the view it came from (former IDs are
 * kept as aliases and never handed out again). Outdated for whoever may still make it (`may`), not found for others.
 */
async function movedSince(tx: Tx, ctx: Ctx, id: string, may: (d: DocRow) => boolean): Promise<ActionResult> {
  const [d] = id ? await tx.select().from(s.documents).where(sql`${s.documents.aliases} @> ${JSON.stringify([id])}::jsonb`) : [];
  return d && may(d) ? stale(ctx, await lastChangedBy(tx, ctx, d.id)) : fail(ctx, msg('Document not found.'));
}

// ── Session (simulated) ──────────────────────────────────────────────────

export async function setLang(lang: string) {
  (await cookies()).set(COOKIE_LANG, lang === 'en' ? 'en' : 'fr', { path: '/', maxAge: YEAR, sameSite: 'lax' });
  await refresh();
}

export async function simulateUser(userId: string, role: string): Promise<ActionResult> {
  const ctx = await getCtx();
  // Signed in through Clavis: the person and the role are the ones Clavis gives, never simulated.
  if (authMode() === 'clavis') return fail(ctx);
  const db = await getDb();
  const [u] = await db.select().from(s.users).where(and(eq(s.users.id, userId), eq(s.users.isSystem, false)));
  if (!u) return fail(ctx);
  const jar = await cookies();
  jar.set(COOKIE_USER, u.id, { path: '/', maxAge: YEAR, sameSite: 'lax' });
  jar.set(COOKIE_ROLE, (SIM_ROLES as readonly string[]).includes(role) ? role : u.role, { path: '/', maxAge: YEAR, sameSite: 'lax' });
  await refresh();
  return { ok: true };
}

// ── Metadata ─────────────────────────────────────────────────────────────

type Fields = {
  title: string; typeCode: string; subtype: string | null; origin: Origin; attachment: Attachment; projectCode: string | null; programCode: string | null; capexCode: string | null;
  department: string; site: string | null; ownerId: string; authorId: string | null; authorText: string | null; conf: Conf; keywords: string[]; lang: string | null;
  reviewDueAt: string | null; expiresAt: string | null; sourceOrg: string | null; externalRef: string | null; receivedAt: string | null;
  projectPhase: string | null; workPackage: string | null; discipline: string | null; researchTheme: string | null; studyId: string | null; ipStatus: string | null; processOwnerId: string | null;
};

function readFields(ctx: Ctx, fd: FormData, base?: DocRow): Fields {
  const pick = <T extends string>(k: string, allowed: readonly T[], fallback: T) => {
    const v = str(fd, k) as T;
    return allowed.includes(v) ? v : fallback;
  };
  const typeCode = str(fd, 'typeCode') || base?.typeCode || '';
  const type = ctx.typeByCode.get(typeCode);
  // fr or en, whatever the case; any other value is kept for validateFields to refuse (unless the document has it).
  const rawLang = opt(fd, 'lang');
  const lang = docLang(rawLang);
  const attachment = pick('attachment', ATTACHMENTS, base?.attachment ?? type?.attachments[0] ?? 'none');
  const origin = pick('origin', ORIGINS, base?.origin ?? type?.origins[0] ?? 'interne');
  return {
    title: str(fd, 'title') || base?.title || '',
    // A sub-type takes its type's spelling when it folds to one of its labels; another value is kept (MET-17).
    typeCode, subtype: canonicalSubtype(type?.subtypes ?? [], opt(fd, 'subtype')).value, origin, attachment,
    projectCode: attachment === 'project' ? opt(fd, 'projectCode') : null,
    programCode: attachment === 'research' ? opt(fd, 'programCode') : null,
    capexCode: attachment === 'capex' ? opt(fd, 'capexCode') : null,
    // Not sent: the user's department, refused by validateFields when inactive; without one, the first active department.
    department: str(fd, 'department') || base?.department || ctx.user.department || ctx.departments.find((d) => d.active)?.code || '',
    site: opt(fd, 'site'),
    ownerId: str(fd, 'ownerId') || base?.ownerId || ctx.user.id,
    ...readAuthor(ctx, fd, base),
    conf: pick('conf', CONF_LEVELS, base?.conf ?? type?.confDefault ?? 'interne'),
    keywords: dedupe(str(fd, 'keywords').split(',').map(cleanTerm).filter(Boolean)),
    lang: lang === undefined ? rawLang : lang,
    reviewDueAt: opt(fd, 'reviewDueAt'), expiresAt: opt(fd, 'expiresAt'),
    sourceOrg: origin === 'externe' ? cleanTerm(str(fd, 'sourceOrg')) || null : null,
    externalRef: origin === 'externe' ? opt(fd, 'externalRef') : null,
    receivedAt: origin === 'externe' ? opt(fd, 'receivedAt') : null,
    projectPhase: attachment === 'project' ? opt(fd, 'projectPhase') : null,
    workPackage: attachment === 'project' ? opt(fd, 'workPackage') : null,
    discipline: attachment === 'project' ? opt(fd, 'discipline') : null,
    researchTheme: attachment === 'research' ? opt(fd, 'researchTheme') : null,
    studyId: attachment === 'research' ? opt(fd, 'studyId') : null,
    ipStatus: attachment === 'research' ? opt(fd, 'ipStatus') : null,
    processOwnerId: origin === 'interne' ? opt(fd, 'processOwnerId') : null,
  };
}

/** Longest free-text author, as the import takes it (lib/importer.ts). */
const AUTHOR_TEXT_MAX = 200;
/** Longest sub-type and most keywords of a document, as the import takes them (lib/importer.ts). */
const DOC_SUBTYPE_MAX = 200;
const KEYWORDS_MAX = 50;

/**
 * The source organisation and keywords of a form read against their vocabularies (lib/vocab.ts): each value becomes the
 * name of the term it stands for (« SIEMENS » → « Siemens »). A value no term stands for is a new term, added only when
 * the form confirms it (`confirmTerm`, one per new value, as the form offers it) or when the document already carries it
 * (`base`); otherwise the form is refused on its field, with the values to confirm (`confirm`, a JSON list), and nothing
 * is written. A value standing for a term the user is not offered (lib/queries.ts offeredTerms: carried only by
 * documents they may not read) is answered exactly the same way, then written as that term once confirmed, without a
 * duplicate: whether such a term exists is not told (D-14; revue du lot 9). `add`: the terms to add with the document, in its transaction (addTerms).
 */
async function readVocab(ctx: Ctx, fd: FormData, f: Fields, base?: DocRow): Promise<{ refused: ActionResult } | { sourceOrg: string | null; keywords: string[]; add: { kind: VocabKind; names: string[] }[] }> {
  const db = await getDb();
  const confirmed = new Set(fd.getAll('confirmTerm').map((x) => vocabKey(String(x))));
  for (const v of [base?.sourceOrg, ...(base?.keywords ?? [])]) if (v) confirmed.add(vocabKey(v));
  const [orgs, kws] = await Promise.all([loadTerms(db, 'source_org'), loadTerms(db, 'keyword')]);
  // A term the user is not offered (met only on documents they may not read) is answered as an unknown one (D-14).
  const offered = ctx.seesAll || (!f.sourceOrg && !f.keywords.length) ? null : await offeredTerms(ctx);
  const ids = (kind: VocabKind) => (offered ? new Set(offered[kind].map((x) => x.id)) : undefined);
  const org = readTerms(orgs, f.sourceOrg ? [f.sourceOrg] : [], confirmed, ids('source_org'));
  const keywords = readTerms(kws, f.keywords, confirmed, ids('keyword'));
  for (const [field, x] of [['sourceOrg', org], ['keywords', keywords]] as const) {
    if (x.unconfirmed.length) {
      const quoted = x.unconfirmed.map((v) => (ctx.lang === 'fr' ? `« ${v} »` : `“${v}”`)).join(', ');
      return { refused: { ok: false, error: ctx.tr('New term, to confirm before adding it to the vocabulary: {terms}.').replace('{terms}', quoted), field, confirm: JSON.stringify(x.unconfirmed) } };
    }
  }
  return { sourceOrg: org.values[0] ?? null, keywords: keywords.values, add: [{ kind: 'source_org', names: org.added }, { kind: 'keyword', names: keywords.added }] };
}

/**
 * The author of a document (MET-10): a person of the group or a free text (external author), never both. The dialogs
 * send `authorKind` ('person' with `authorId`, 'text' with `authorText`); the value left empty is refused by
 * authorMissing, an unknown person by validateFields. Without `authorKind` (partial calls): a text when one is sent,
 * else a person when one is sent, else the document's current author, or the creator for a new document.
 */
function readAuthor(ctx: Ctx, fd: FormData, base?: DocRow): Pick<Fields, 'authorId' | 'authorText'> {
  const kind = str(fd, 'authorKind');
  const text = opt(fd, 'authorText');
  const person = opt(fd, 'authorId');
  if (kind === 'text') return { authorId: null, authorText: text };
  if (kind === 'person') return { authorId: person, authorText: null };
  if (text) return { authorId: null, authorText: text };
  if (person) return { authorId: person, authorText: null };
  return base ? { authorId: base.authorId, authorText: base.authorText } : { authorId: ctx.user.id, authorText: null };
}

/** The author kind a dialog chose, its value left empty: refused on the field to fill. */
function authorMissing(ctx: Ctx, fd: FormData): ActionResult | null {
  const kind = str(fd, 'authorKind');
  if (kind === 'text' && !opt(fd, 'authorText')) return { ok: false, error: ctx.tr('Enter the document’s author.'), field: 'authorText' };
  if (kind === 'person' && !opt(fd, 'authorId')) return { ok: false, error: ctx.tr('Enter the document’s author.'), field: 'authorId' };
  return null;
}

/** Metadata fields an edit changes, with their values before and after (retention follows a change of type). */
function metaChanges(d: DocRow, f: Fields, retention: Partial<Pick<DocRow, 'retentionYears' | 'retentionTrigger' | 'retentionDisposition' | 'retentionOverride'>>): AuditChange[] {
  return changes([
    ...(Object.keys(f) as (keyof Fields)[]).map((k): [string, AuditValue, AuditValue] => [k, d[k], f[k]]),
    ['retention', retentionValue(d), retentionValue({ ...d, ...retention })],
    ['retentionOverride', d.retentionOverride, retention.retentionOverride ?? d.retentionOverride],
  ]);
}

/**
 * Business rules of the register: type admits origin, attachment and confidentiality; contextual fields are filled.
 * An inactive type, programme, department or site is refused, except for a document that already has it (`current`).
 */
function validateFields(ctx: Ctx, f: Fields, current?: Pick<DocRow, 'typeCode' | 'programCode' | 'capexCode' | 'department' | 'site' | 'lang'>): ActionResult | null {
  const type = ctx.typeByCode.get(f.typeCode);
  if (!f.title || !type || !(type.active || type.code === current?.typeCode)) return fail(ctx);
  // A record of the personnel file is filed by Cursus only (POST /api/documents, lib/records.ts): never on screen.
  if (isRecordType(f.typeCode)) return fail(ctx, msg('Personnel file record kept by Cursus: it is not changed in Codex.'));
  if (!type.origins.includes(f.origin) || !type.attachments.includes(f.attachment)) return fail(ctx, msg('This type does not admit this origin or attachment.'));
  if (!type.confAllowed.includes(f.conf)) return fail(ctx, msg('Confidentiality level not allowed for this type.'));
  if (f.attachment === 'project' && !ctx.projects.some((p) => p.code === f.projectCode)) return fail(ctx, msg('Choose the project.'));
  // An inactive programme (closed) is no longer offered, except to a document that already has it.
  if (f.attachment === 'research' && !ctx.programs.some((p) => p.code === f.programCode && (p.active || p.code === current?.programCode))) return fail(ctx, msg('Choose the research programme.'));
  // A CAPEX Arche no longer publishes (inactive) is no longer offered, except to a document that already has it.
  if (f.attachment === 'capex' && !ctx.capex.some((c) => c.code === f.capexCode && (c.active || c.code === current?.capexCode))) return fail(ctx, msg('Choose the CAPEX.'));
  if (f.origin === 'externe' && !f.sourceOrg) return fail(ctx, msg('The source organisation is required for an external document.'));
  // Controlled values (point 59): the language is fr, en or none (a document that has another one keeps it); the lengths
  // the import admits for the sub-type, the keywords and the source organisation.
  if (f.lang && docLang(f.lang) === undefined && f.lang !== current?.lang) return { ok: false, error: ctx.tr('Language not allowed: French, English or none.'), field: 'lang' };
  if (f.subtype && f.subtype.length > DOC_SUBTYPE_MAX) return { ok: false, error: ctx.tr('Value too long ({n} characters at most).').replace('{n}', String(DOC_SUBTYPE_MAX)), field: 'subtype' };
  if (f.keywords.length > KEYWORDS_MAX || f.keywords.some((k) => k.length > VOCAB_MAX.keyword)) return { ok: false, error: ctx.tr('At most {n} keywords, of {len} characters at most each.').replace('{n}', String(KEYWORDS_MAX)).replace('{len}', String(VOCAB_MAX.keyword)), field: 'keywords' };
  if (f.sourceOrg && f.sourceOrg.length > VOCAB_MAX.source_org) return { ok: false, error: ctx.tr('Value too long ({n} characters at most).').replace('{n}', String(VOCAB_MAX.source_org)), field: 'sourceOrg' };
  // A department or a site made inactive (Administration › Organisation) is no longer offered, except where it is set.
  const dept = ctx.departments.find((d) => d.code === f.department);
  if (!dept) return fail(ctx);
  if (!dept.active && dept.code !== current?.department) return { ok: false, error: ctx.tr('This department is inactive: it is no longer offered, except where it is already set.'), field: 'department' };
  const site = f.site ? ctx.sites.find((x) => x.key === f.site) : null;
  if (site === undefined) return fail(ctx);
  if (site && !site.active && site.key !== current?.site) return { ok: false, error: ctx.tr('This site is inactive: it is no longer offered, except where it is already set.'), field: 'site' };
  if (!ctx.users.has(f.ownerId) || ctx.users.get(f.ownerId)!.isSystem) return fail(ctx);
  // The author: a person of the group (not a system actor) or a free text (readAuthor). A record migrated without one
  // shows its owner (docView), whom the edit dialog proposes.
  if (f.authorId && (!ctx.users.has(f.authorId) || ctx.users.get(f.authorId)!.isSystem)) return { ok: false, error: ctx.tr('This author is not a person of the group.'), field: 'authorId' };
  if (f.authorText && f.authorText.length > AUTHOR_TEXT_MAX) return { ok: false, error: ctx.tr('The author fits in {n} characters at most.').replace('{n}', String(AUTHOR_TEXT_MAX)), field: 'authorText' };
  if (f.processOwnerId && !ctx.users.has(f.processOwnerId)) return fail(ctx);
  // Dates: real calendar days, sent by the form as YYYY-MM-DD (a Server Action can be called with anything).
  for (const [k, label] of [['reviewDueAt', msg('Review date')], ['expiresAt', msg('Expiry date')], ['receivedAt', msg('Received on')]] as const) {
    const v = f[k];
    if (v && parseIsoDay(v) !== v) return { ok: false, error: `${ctx.tr(label)} : ${ctx.tr('invalid date, enter a calendar day (YYYY-MM-DD).')}`, field: k };
  }
  // The rule that needs no revision (a reception in the future); createDocument and updateMeta check the others.
  const dated = dateIssues({ ...f, issuedAt: null, effective: null }, todayIso())[0];
  return dated ? dateFail(ctx, dated) : null;
}

/**
 * After a write: the page again (next/cache refresh), and the tasks and approvals Codex publishes to the suite
 * (lib/published-tasks.ts), once the transaction has committed.
 */
async function refresh(): Promise<void> {
  await republishTasks();
  refreshPage();
}

// ── Documents ────────────────────────────────────────────────────────────

/** Runs a transaction that records a staged file; the file is removed when the transaction throws. */
async function withStaged<T>(staged: StagedFile | null, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    await discardFile(staged);
    throw err;
  }
}

/**
 * New document: ID TYPE-CONTEXTE-SEQ, revision A in draft, and working version A.1 from an uploaded file or a copy of
 * a template (FRM-QMS-…). Without either, the document exists with its ID and waits for its first working version.
 */
export async function createDocument(...args: Parameters<typeof createDocumentNow>): Promise<ActionResult> {
  return traceAction('createDocument', () => createDocumentNow(...args));
}
async function createDocumentNow(fd: FormData): Promise<ActionResult> {
  const ctx = await getCtx();
  const busy = throttled(ctx);
  if (busy) return busy;
  if (!ctx.can('upload')) return denied(ctx, 'upload');
  const f = readFields(ctx, fd);
  const invalid = authorMissing(ctx, fd) ?? validateFields(ctx, f);
  if (invalid) return invalid;
  // A new document is issued today at the earliest: its expiry and its review come after.
  const dated = dateIssues({ ...f, issuedAt: null, issueFrom: todayIso(), effective: null }, todayIso())[0];
  if (dated) return dateFail(ctx, dated);
  const vocab = await readVocab(ctx, fd, f);
  if ('refused' in vocab) return vocab.refused;
  f.sourceOrg = vocab.sourceOrg;
  f.keywords = vocab.keywords;
  const type = ctx.typeByCode.get(f.typeCode)!;
  const file = uploadedFile(fd);
  const templateId = opt(fd, 'templateId');
  const expectedId = Number(str(fd, 'expectedId')) || null;
  const db = await getDb();

  let template: { buf: Buffer; name: string; mime: string; title: string } | null = null;
  if (!file && templateId) {
    // Same rule as the templates the dialog offers (listTemplates): a template the user cannot see does not exist for them.
    const [tpl] = await db.select().from(s.documents).where(eq(s.documents.id, templateId));
    if (!tpl || !isUsableTemplate(ctx, tpl, await getAccessIndex(ctx))) return fail(ctx, msg('Document not found.'));
    const [rev] = await db.select().from(s.revisions).where(and(eq(s.revisions.docId, tpl.id), eq(s.revisions.status, 'in_force')));
    if (!rev) return fail(ctx, msg('Document not found.'));
    const [v] = await db.select().from(s.workingVersions).where(eq(s.workingVersions.revisionId, rev.id)).orderBy(desc(s.workingVersions.n)).limit(1);
    template = { buf: Buffer.alloc(0), name: v?.fileName ?? '', mime: v?.mime ?? '', title: tpl.title };
    if (v?.fileKey) {
      try {
        template.buf = await readStored(v.storage, v.fileKey);
      } catch {
        return fail(ctx, msg('Something went wrong'), tpl.id);
      }
      // A template whose stored bytes no longer match the fingerprint recorded at its upload is not copied.
      if (v.sha256 && sha256Of(template.buf) !== v.sha256) {
        log.error('template file altered', { doc: tpl.id, version: v.id });
        return fail(ctx, msg('This template’s file no longer matches its SHA-256 fingerprint: copy refused, tell a records manager'), tpl.id);
      }
    }
  }
  if (expectedId) {
    // A piece Keystone expects is filled by a document of its type only.
    const [exp] = await db.select().from(s.projectExpected).where(eq(s.projectExpected.id, expectedId));
    if (exp?.typeCode && exp.typeCode !== f.typeCode) return fail(ctx, msg('This piece expects a document of type'), exp.typeCode);
  }

  const today = todayIso();
  // The file goes to the store before the transaction: an upload never holds the database.
  let staged: StagedFile | null;
  try {
    staged = file ? await stageUpload(file, { userId: ctx.user.id, entry: 'create' })
      : template?.buf.length ? await stageFile(template.buf, template.name, template.mime, { userId: ctx.user.id, entry: 'template', doc: templateId ?? undefined })
      : null;
  } catch (err) {
    // A template stored before formats were checked, or in a format refused since, is checked again here.
    return refusedFile(ctx, err, file ? undefined : templateId ?? undefined);
  }
  // A copy of a template is that template's file by design: only a file sent by the user is compared.
  const warning = file && staged ? await duplicateWarning(ctx, staged.sha256) : undefined;
  const id = await withStaged(staged, () => db.transaction(async (tx) => {
    for (const x of vocab.add) await addTerms(tx, x.kind, x.names, ctx.user.id);
    const id = await nextDocId(tx, f);
    await tx.insert(s.documents).values({
      id, ...f, family: type.family, templateId: template ? templateId : null,
      status: 'draft', revWorking: 'A', createdAt: today, modifiedAt: today,
      retentionYears: type.retentionYears, retentionTrigger: type.retentionTrigger, retentionDisposition: type.retentionDisposition,
    });
    // Its creator holds the modification of its first revision (O-12).
    const [rev] = await tx.insert(s.revisions).values({ docId: id, letter: 'A', status: 'draft', createdAt: today, holderId: ctx.user.id, heldSince: new Date().toISOString() }).returning();
    if (staged || template) {
      const comment = template ? { fr: `Créé depuis le modèle ${templateId} « ${template.title} »`, en: `Created from template ${templateId} “${template.title}”` } : { fr: 'Dépôt initial', en: 'Initial upload' };
      await tx.insert(s.workingVersions).values({ revisionId: rev.id, docId: id, n: 1, comment, authorId: ctx.user.id, date: today, ...(staged ? fileColumns(staged) : {}) });
    }
    // The template, only when its file was copied (an uploaded file wins over a template the dialog also sent).
    const source = template ? templateId : null;
    await audit(tx, ctx.user.id, 'upload', id, `A.1${source ? ` · ${source}` : ''}`, rev.id, {
      ...(staged ? { sha256: staged.sha256 } : {}),
      text: { code: 'version', params: { label: 'A.1', ...(staged ? { size: staged.size } : {}), ...(source ? { template: source } : {}) } },
    });
    if (f.attachment === 'project' && f.projectCode && expectedId) {
      // A document filed for a piece Keystone expects fills that piece (only if it is still missing).
      // Filled only if still empty when written: two documents filed for the same piece at once never both take it.
      const [exp] = await tx.update(s.projectExpected).set({ docId: id })
        .where(and(eq(s.projectExpected.id, expectedId), eq(s.projectExpected.projectCode, f.projectCode), isNull(s.projectExpected.docId), or(isNull(s.projectExpected.typeCode), eq(s.projectExpected.typeCode, f.typeCode))))
        .returning();
      if (exp) {
        const label = typeof exp.label === 'string' ? { fr: exp.label, en: exp.label } : exp.label;
        // No document ID in the project feed: every reader of the project sees it, the draft is visible to its circle only.
        await tx.insert(s.projectEvents).values({ projectCode: f.projectCode, at: nowStamp(), text: { fr: `Pièce « ${label.fr} » déposée`, en: `“${label.en}” filed` } });
      }
    }
    return id;
  }));
  if (staged) await nameStoredFile(staged, id, 'A.1');
  await refresh();
  return { ok: true, href: docHref(id, f.attachment === 'project' ? 'project' : 'meta'), message: `${ctx.tr('Assigned ID')} : ${id}`, ...(warning ? { warning } : {}) };
}

/**
 * An upload or an approval request (`from`) from a dialog that did not show the last working version of the revision
 * drafted (`rev`), as its `base` says (lib/concurrency.ts workingIssue): refused, naming the version uploaded since and
 * its author, or as an outdated record (another revision, no base). Null when the base is the last version.
 */
async function uploadBehind(tx: Tx, ctx: Ctx, docId: string, rev: { id: number; letter: string }, base: WorkingBase | null, from: 'upload' | 'validate' = 'upload'): Promise<ActionResult | null> {
  const [latest] = await tx.select().from(s.workingVersions).where(eq(s.workingVersions.revisionId, rev.id)).orderBy(desc(s.workingVersions.n)).limit(1);
  const issue = workingIssue(base, rev, latest);
  if (issue === 'newer') return { ok: false, error: workingStaleText(ctx.tr, `${rev.letter}.${latest.n}`, ctx.userName(latest.authorId), from), stale: true };
  return issue ? stale(ctx, base ? await lastChangedBy(tx, ctx, docId) : null) : null;
}

/**
 * Next working version (A.2, A.3…) of the revision being drafted. The dialog sends the last working version it showed
 * (`baseRevision`, `baseVersion`): when another was uploaded since, the upload is refused with its label and author,
 * rather than added on top of a version its author has not seen (D-12 keeps both).
 */
export async function addWorkingVersion(...args: Parameters<typeof addWorkingVersionNow>): Promise<ActionResult> {
  return traceAction('addWorkingVersion', () => addWorkingVersionNow(...args));
}
async function addWorkingVersionNow(fd: FormData): Promise<ActionResult> {
  const ctx = await getCtx();
  const busy = throttled(ctx);
  if (busy) return busy;
  if (!ctx.can('upload')) return denied(ctx, 'upload');
  const docId = str(fd, 'docId');
  const file = uploadedFile(fd);
  if (!file) return fail(ctx, msg('Choose a file'));
  const base = seenWorkingBase(fd.get('baseRevision'), fd.get('baseVersion'));
  const db = await getDb();
  const ix = await getAccessIndex(ctx);
  const [d] = await db.select().from(s.documents).where(eq(s.documents.id, docId));
  if (!d) return movedSince(db, ctx, docId, (x) => canRead(ctx, x, ix) && mayWorkOnDraft(ctx, x, ix));
  // Access first: a document the user cannot see gives nothing away, not even its lock.
  if (!canRead(ctx, d, ix)) return fail(ctx, msg('Document not found.'));
  if (!mayWorkOnDraft(ctx, d, ix)) return fail(ctx, msg('Permission required'));
  const lock = lockOf(d);
  if (lock) return fail(ctx, LOCK_LABEL[lock]);
  const open = await workingRevision(db, docId);
  if (!open) return fail(ctx, msg('Only a document in force can be the subject of a change or withdrawal request.'));
  if (open.status !== 'draft') return fail(ctx, msg('This revision is not a draft.'));
  const notMine = notHolder(ctx, open);
  if (notMine) return fail(ctx, notMine);
  // Before the file goes to the store, and again in the transaction.
  const behind = await uploadBehind(db, ctx, docId, open, base);
  if (behind) return behind;
  let staged: StagedFile;
  try {
    staged = await stageUpload(file, { userId: ctx.user.id, entry: 'working', doc: docId });
  } catch (err) {
    return refusedFile(ctx, err);
  }
  const warning = await duplicateWarning(ctx, staged.sha256);
  const comment = str(fd, 'comment');
  const res = await withStaged(staged, () => db.transaction(async (tx): Promise<{ err: string } | { behind: ActionResult } | { label: string }> => {
    // Checked again inside the transaction: a validation request or another upload may have come in during the upload.
    const cur = await lockDoc(tx, docId);
    if (!cur) return { err: msg('Document not found.') };
    const locked = lockOf(cur);
    if (locked) return { err: LOCK_LABEL[locked] };
    const rev = await workingRevision(tx, docId);
    if (!rev || rev.id !== open.id || rev.status !== 'draft') return { err: msg('This revision is not a draft.') };
    // The modification may have been released or taken by someone else meanwhile.
    const taken = notHolder(ctx, rev);
    if (taken) return { err: taken };
    const late = await uploadBehind(tx, ctx, docId, rev, base);
    if (late) return { behind: late };
    const [{ max }] = await tx.select({ max: sql<number>`coalesce(max(${s.workingVersions.n}), 0)::int` }).from(s.workingVersions).where(eq(s.workingVersions.revisionId, rev.id));
    const n = max + 1;
    await tx.insert(s.workingVersions).values({ revisionId: rev.id, docId, n, comment: comment || { fr: 'Nouvelle version de travail', en: 'New working version' }, authorId: ctx.user.id, date: todayIso(), ...fileColumns(staged) });
    await tx.update(s.documents).set({ modifiedAt: todayIso() }).where(eq(s.documents.id, docId));
    await audit(tx, ctx.user.id, 'working', docId, `${rev.letter}.${n}`, rev.id, { sha256: staged.sha256, text: { code: 'version', params: { label: `${rev.letter}.${n}`, size: staged.size } } });
    return { label: `${rev.letter}.${n}` };
  }));
  if (!('label' in res)) {
    await discardFile(staged);
    return 'err' in res ? fail(ctx, res.err) : res.behind;
  }
  await nameStoredFile(staged, docId, res.label);
  await refresh();
  return { ok: true, href: docHref(docId, 'versions'), ...(warning ? { warning } : {}) };
}

/**
 * « Restaurer » (Révisions tab, point 65): the next working version of the revision being drafted, made of the file of
 * an earlier working version of that same revision (D-12 keeps every version: nothing is removed or rewritten). Same
 * checks as addWorkingVersion (upload permission, the document readable and its drafting circle, lock, revision in
 * draft, last version seen), and only a version of the open draft with a file, not its last one. Going back to a
 * revision in force is a change request to Vigie (D-16), never this. The copy is checked against the fingerprint
 * recorded at its upload, then goes through the store's checks again (format, size, virus scan).
 */
export async function restoreWorkingVersion(...args: Parameters<typeof restoreWorkingVersionNow>): Promise<ActionResult> {
  return traceAction('restoreWorkingVersion', () => restoreWorkingVersionNow(...args));
}
async function restoreWorkingVersionNow(docId: string, versionId: number, base: WorkingBase | null): Promise<ActionResult> {
  const ctx = await getCtx();
  const busy = throttled(ctx);
  if (busy) return busy;
  if (!ctx.can('upload')) return denied(ctx, 'upload');
  const seen = seenWorkingBase(base?.revisionId, base?.n);
  if (typeof docId !== 'string' || !Number.isSafeInteger(versionId)) return fail(ctx, msg('Document not found.'));
  const db = await getDb();
  const ix = await getAccessIndex(ctx);
  const [d] = await db.select().from(s.documents).where(eq(s.documents.id, docId));
  if (!d) return movedSince(db, ctx, docId, (x) => canRead(ctx, x, ix) && mayWorkOnDraft(ctx, x, ix));
  // Access first: a document the user cannot see gives nothing away, not even its lock or its versions.
  if (!canRead(ctx, d, ix)) return fail(ctx, msg('Document not found.'));
  if (!mayWorkOnDraft(ctx, d, ix)) return fail(ctx, msg('Permission required'));
  const lock = lockOf(d);
  if (lock) return fail(ctx, LOCK_LABEL[lock]);
  const open = await workingRevision(db, docId);
  if (!open) return fail(ctx, msg('Only a document in force can be the subject of a change or withdrawal request.'));
  if (open.status !== 'draft') return fail(ctx, msg('This revision is not a draft.'));
  const notMine = notHolder(ctx, open);
  if (notMine) return fail(ctx, notMine);
  // A version of another revision (one in force, superseded or cancelled) or of another document is not restored here.
  const [v] = await db.select().from(s.workingVersions).where(and(eq(s.workingVersions.id, versionId), eq(s.workingVersions.docId, docId), eq(s.workingVersions.revisionId, open.id)));
  if (!v) return fail(ctx, msg('Only a working version of the draft revision can be restored. Going back to a revision in force is a change request in Vigie.'));
  const behind = await uploadBehind(db, ctx, docId, open, seen);
  if (behind) return behind;
  if (seen && v.n >= seen.n) return fail(ctx, msg('This is already the latest working version of the draft.'));
  if (!v.fileKey) return fail(ctx, msg('This working version has no file to restore.'));
  const from = `${open.letter}.${v.n}`;
  let buf: Buffer;
  try {
    buf = await readStored(v.storage, v.fileKey);
  } catch {
    return fail(ctx, msg('Something went wrong'), from);
  }
  // A file whose stored bytes no longer match the fingerprint recorded at its upload is not copied (lib/integrity.ts).
  if (v.sha256 && sha256Of(buf) !== v.sha256) {
    log.error('restored file altered', { doc: docId, version: v.id });
    return fail(ctx, msg('This version’s file no longer matches its SHA-256 fingerprint: restore refused, tell a records manager'), from);
  }
  let staged: StagedFile;
  try {
    staged = await stageFile(buf, v.fileName ?? `${docId}_${from}`, v.mime ?? '', { userId: ctx.user.id, entry: 'working', doc: docId });
  } catch (err) {
    return refusedFile(ctx, err);
  }
  const res = await withStaged(staged, () => db.transaction(async (tx): Promise<{ err: string } | { behind: ActionResult } | { label: string }> => {
    // Checked again inside the transaction: a validation request or another upload may have come in meanwhile.
    const cur = await lockDoc(tx, docId);
    if (!cur) return { err: msg('Document not found.') };
    const locked = lockOf(cur);
    if (locked) return { err: LOCK_LABEL[locked] };
    const rev = await workingRevision(tx, docId);
    if (!rev || rev.id !== open.id || rev.status !== 'draft') return { err: msg('This revision is not a draft.') };
    const taken = notHolder(ctx, rev);
    if (taken) return { err: taken };
    const late = await uploadBehind(tx, ctx, docId, rev, seen);
    if (late) return { behind: late };
    const [{ max }] = await tx.select({ max: sql<number>`coalesce(max(${s.workingVersions.n}), 0)::int` }).from(s.workingVersions).where(eq(s.workingVersions.revisionId, rev.id));
    if (v.n >= max) return { err: msg('This is already the latest working version of the draft.') };
    const n = max + 1;
    const label = `${rev.letter}.${n}`;
    await tx.insert(s.workingVersions).values({ revisionId: rev.id, docId, n, comment: { fr: `Restaurée depuis ${from}`, en: `Restored from ${from}` }, authorId: ctx.user.id, date: todayIso(), ...fileColumns(staged) });
    await tx.update(s.documents).set({ modifiedAt: todayIso() }).where(eq(s.documents.id, docId));
    await audit(tx, ctx.user.id, 'working', docId, `${label} · ${from}`, rev.id, { sha256: staged.sha256, text: { code: 'version_restored', params: { label, from, size: staged.size } } });
    return { label };
  }));
  if (!('label' in res)) {
    await discardFile(staged);
    return 'err' in res ? fail(ctx, res.err) : res.behind;
  }
  await nameStoredFile(staged, docId, res.label);
  await refresh();
  return { ok: true, href: docHref(docId, 'versions'), message: ctx.tr('Working version {label} created from {from}').replace('{label}', res.label).replace('{from}', from) };
}

/**
 * A piece Keystone expects stays filled only by a document of its project and type: after a reclassification, the
 * pieces the document no longer matches are expected again (the project feed says so, without the document's ID).
 */
async function releasePieces(tx: Tx, docId: string, f: Fields) {
  const filled = await tx.select().from(s.projectExpected).where(eq(s.projectExpected.docId, docId));
  for (const p of filled) {
    if (f.attachment === 'project' && p.projectCode === f.projectCode && (!p.typeCode || p.typeCode === f.typeCode)) continue;
    await tx.update(s.projectExpected).set({ docId: null }).where(eq(s.projectExpected.id, p.id));
    const label = typeof p.label === 'string' ? { fr: p.label, en: p.label } : p.label;
    await tx.insert(s.projectEvents).values({ projectCode: p.projectCode, at: nowStamp(), text: { fr: `Pièce « ${label.fr} » de nouveau attendue : le document déposé a été reclassé`, en: `“${label.en}” expected again: the filed document was reclassified` } });
  }
}

/**
 * Edit metadata. Until a revision has been approved, a change of type or context re-codifies the document.
 * Type and context resolve the approval circuit: they cannot change while a workflow runs.
 * The form sends back the version of the record it was filled from (`version`): every field it sends overwrites the
 * stored one, so a record changed since is refused as outdated, with nothing written (lib/concurrency.ts).
 */
export async function updateMeta(...args: Parameters<typeof updateMetaNow>): Promise<ActionResult> {
  return traceAction('updateMeta', () => updateMetaNow(...args));
}
async function updateMetaNow(fd: FormData): Promise<ActionResult> {
  const ctx = await getCtx();
  const busy = throttled(ctx);
  if (busy) return busy;
  if (!ctx.can('edit')) return denied(ctx, 'edit');
  const docId = str(fd, 'docId');
  const seen = seenVersion(fd.get('version'));
  const db = await getDb();
  const ix = await getAccessIndex(ctx);
  const mayEdit = (x: DocRow) => ctx.seesAll || x.ownerId === ctx.user.id;
  const [d] = await db.select().from(s.documents).where(eq(s.documents.id, docId));
  if (!d) return movedSince(db, ctx, docId, (x) => canRead(ctx, x, ix) && mayEdit(x));
  if (!canRead(ctx, d, ix)) return fail(ctx, msg('Document not found.'));
  if (!mayEdit(d)) return fail(ctx, msg('Permission required'));
  // Kept by Cursus, which filed it (lib/records.ts): its metadata and readers do not change in Codex.
  if (isRecordType(d.typeCode)) return fail(ctx, msg('Personnel file record kept by Cursus: it is not changed in Codex.'));
  const lock = lockOf(d);
  if (lock) return fail(ctx, LOCK_LABEL[lock]);
  if (d.version !== seen) return stale(ctx, seen === null ? null : await lastChangedBy(db, ctx, docId));
  const f = readFields(ctx, fd, d);
  const invalid = authorMissing(ctx, fd) ?? validateFields(ctx, f, d);
  if (invalid) return invalid;
  const vocab = await readVocab(ctx, fd, f, d);
  if ('refused' in vocab) return vocab.refused;
  f.sourceOrg = vocab.sourceOrg;
  f.keywords = vocab.keywords;
  const type = ctx.typeByCode.get(f.typeCode)!;
  const reclassified = f.typeCode !== d.typeCode || f.attachment !== d.attachment || f.projectCode !== d.projectCode || f.programCode !== d.programCode || f.capexCode !== d.capexCode || f.department !== d.department;
  const res = await db.transaction(async (tx): Promise<{ err: string } | { date: DateIssue } | { id: string } | { stale: string | null }> => {
    // Again where it is written: what changed since the check above would be overwritten by the form's fields.
    const [cur] = await tx.select({ version: s.documents.version }).from(s.documents).where(eq(s.documents.id, docId)).for('update');
    if (cur?.version !== seen) return { stale: cur ? await lastChangedBy(tx, ctx, docId) : null };
    if (reclassified && (await activeWorkflow(tx, docId))) return { err: msg('Approval workflow in progress: wait for its decision, or for its requester (or a records manager) to recall the request, before changing the type or context.') };
    const revs = await tx.select().from(s.revisions).where(eq(s.revisions.docId, docId));
    // Dates the dialog edits, against the issue date and the revisions' effective dates on record (which it does not
    // edit): every date, changed or not. Then the dates this edit enters, against what can only happen from today on:
    // the approval of a revision in review, the first issue of a document not issued yet. A date left as it is is not
    // held to these, which time alone may break (an expired document under renewal keeps its expiry until then).
    const today = todayIso();
    const ahead = latestEffect(revs, today);
    const entered = { reviewDueAt: f.reviewDueAt !== d.reviewDueAt ? f.reviewDueAt : null, expiresAt: f.expiresAt !== d.expiresAt ? f.expiresAt : null, receivedAt: null };
    const dated = [
      ...dateIssues({ ...f, issuedAt: d.issuedAt, effective: latestEffect(revs) }, today),
      ...dateIssues({ ...entered, issuedAt: d.issuedAt, issueFrom: issueFrom(d.issuedAt, ahead, today), effective: ahead }, today),
    ].find((i) => i.field !== 'effective');
    if (dated) return { date: dated };
    for (const x of vocab.add) await addTerms(tx, x.kind, x.names, ctx.user.id);
    const everApproved = revs.some((r) => r.approvedAt);
    let id = docId;
    if (!everApproved && !idMatches(docId, f)) {
      id = await nextDocId(tx, f);
      // documents.id cascades to every table that references it. The journal is append-only: its entries keep the
      // former ID, kept as an alias, and this entry links it to the new one (listAudit reads both).
      await tx.update(s.documents).set({ id, aliases: [...d.aliases, docId] }).where(eq(s.documents.id, docId));
      // Before any approval, the reclassification belongs to the revision being drafted.
      await audit(tx, ctx.user.id, 'reclass', id, `${docId} → ${id}`, revs.find((r) => r.status === 'draft' || r.status === 'in_review')?.id ?? null);
    }
    // A new type brings its own rule: a derogation granted under the former type does not carry over (D-20).
    const retention = f.typeCode !== d.typeCode ? { retentionYears: type.retentionYears, retentionTrigger: type.retentionTrigger, retentionDisposition: type.retentionDisposition, retentionOverride: false } : {};
    await tx.update(s.documents).set({ ...f, family: type.family, ...retention, modifiedAt: todayIso() }).where(eq(s.documents.id, id));
    // A document that is no longer a template is offered for no type any more.
    const unlinked = d.typeCode === TEMPLATE_TYPE && f.typeCode !== TEMPLATE_TYPE
      ? (await tx.delete(s.templateTypes).where(eq(s.templateTypes.docId, id)).returning()).map((x) => x.typeCode).sort()
      : [];
    // The values changed, with what decides who reads them: the strictest level across the change, and whether a
    // revision was in force (work on a draft stays in its drafting circle, D-14).
    const changed = [...metaChanges(d, f, retention), ...changes([['templateTypes', unlinked, null]])];
    const strictest = CONF_LEVELS[Math.max(CONF_LEVELS.indexOf(d.conf), CONF_LEVELS.indexOf(f.conf))] ?? f.conf;
    await audit(tx, ctx.user.id, 'edit', id, d.revInForce ?? d.revWorking ?? '', null, changed.length ? { changes: changed, doc: { conf: strictest, inForce: !!d.revInForce } } : null);
    // Named readers only count for confidential levels (lib/access.ts): below, they are dropped rather than left unseen.
    if (!readersApply(f.conf)) {
      const dropped = await tx.delete(s.documentReaders).where(eq(s.documentReaders.docId, id)).returning();
      if (dropped.length) await audit(tx, ctx.user.id, 'edit', id, '', null, { text: { code: 'readers', params: { n: 0 } } });
    }
    if (f.attachment !== d.attachment || f.projectCode !== d.projectCode || f.typeCode !== d.typeCode) await releasePieces(tx, id, f);
    return { id };
  });
  if ('err' in res) return fail(ctx, res.err);
  if ('date' in res) return dateFail(ctx, res.date);
  if ('stale' in res) return stale(ctx, res.stale);
  const newId = res.id;
  // Stored files follow the new ID (outside the transaction, as every store call).
  if (newId !== docId) await renameDocFiles(newId);
  await refresh();
  return { ok: true, message: newId !== docId ? `${ctx.tr('Reclassification')} : ${newId}` : ctx.tr('Changes saved'), href: newId !== docId ? docHref(newId, 'meta') : undefined };
}

/**
 * Named readers of a confidential or "très confidentiel" document (owner or records manager, with the edit permission).
 * `version`: the version of the record the dialog showed; the list replaces the stored one, so a record changed since
 * is refused as outdated, as by updateMeta (lib/concurrency.ts).
 */
export async function setReaders(...args: Parameters<typeof setReadersNow>): Promise<ActionResult> {
  return traceAction('setReaders', () => setReadersNow(...args));
}
async function setReadersNow(docId: string, userIds: string[], version: number): Promise<ActionResult> {
  const ctx = await getCtx();
  const busy = throttled(ctx);
  if (busy) return busy;
  if (!ctx.can('edit')) return denied(ctx, 'edit');
  const seen = seenVersion(version);
  const db = await getDb();
  const ix = await getAccessIndex(ctx);
  const mayEdit = (x: DocRow) => ctx.seesAll || x.ownerId === ctx.user.id;
  const [d] = await db.select().from(s.documents).where(eq(s.documents.id, docId));
  if (!d) return movedSince(db, ctx, docId, (x) => canRead(ctx, x, ix) && mayEdit(x));
  if (!canRead(ctx, d, ix)) return fail(ctx, msg('Document not found.'));
  if (!mayEdit(d)) return fail(ctx, msg('Permission required'));
  // Kept by Cursus, which filed it (lib/records.ts): its metadata and readers do not change in Codex.
  if (isRecordType(d.typeCode)) return fail(ctx, msg('Personnel file record kept by Cursus: it is not changed in Codex.'));
  const lock = lockOf(d);
  if (lock) return fail(ctx, LOCK_LABEL[lock]);
  if (d.version !== seen) return stale(ctx, seen === null ? null : await lastChangedBy(db, ctx, docId));
  const ids = dedupe(userIds).filter((u) => ctx.users.has(u) && !ctx.users.get(u)!.isSystem);
  // Below "confidentiel" readers have no effect: leftovers can only be removed.
  if (ids.length && !readersApply(d.conf)) return fail(ctx, msg('Confidentiality level not allowed for this type.'));
  const res = await db.transaction(async (tx): Promise<{ stale: string | null } | null> => {
    const [cur] = await tx.select({ version: s.documents.version }).from(s.documents).where(eq(s.documents.id, docId)).for('update');
    if (cur?.version !== seen) return { stale: cur ? await lastChangedBy(tx, ctx, docId) : null };
    await tx.delete(s.documentReaders).where(eq(s.documentReaders.docId, docId));
    if (ids.length) await tx.insert(s.documentReaders).values(ids.map((userId) => ({ docId, userId })));
    // The readers are kept apart from the row: its version is raised here, for the dialogs open on the record.
    await tx.update(s.documents).set({ version: sql`${s.documents.version} + 1` }).where(eq(s.documents.id, docId));
    await audit(tx, ctx.user.id, 'edit', docId, '', null, { text: { code: 'readers', params: { n: ids.length } } });
    return null;
  });
  if (res) return stale(ctx, res.stale);
  await refresh();
  return { ok: true, message: ctx.tr('Changes saved') };
}

/**
 * Types a template is meant for (« Nouveau depuis un modèle » offers it first to a document of these types): on a
 * template (type FRM), by its owner or a records manager with the edit permission (access.ts mayLinkTemplate), not
 * locked. Each code is a type of the register, active unless the template is already linked to it. `version`: of the
 * record the dialog showed (lib/concurrency.ts), raised here as for the named readers. Journaled as a metadata edit,
 * before → after, its values within the drafting circle until a revision is in force (D-14).
 */
export async function setTemplateTypes(...args: Parameters<typeof setTemplateTypesNow>): Promise<ActionResult> {
  return traceAction('setTemplateTypes', () => setTemplateTypesNow(...args));
}
async function setTemplateTypesNow(docId: string, typeCodes: string[], version: number): Promise<ActionResult> {
  const ctx = await getCtx();
  const busy = throttled(ctx);
  if (busy) return busy;
  if (!ctx.can('edit')) return denied(ctx, 'edit');
  const seen = seenVersion(version);
  const db = await getDb();
  const ix = await getAccessIndex(ctx);
  const [d] = await db.select().from(s.documents).where(eq(s.documents.id, String(docId)));
  if (!d) return movedSince(db, ctx, String(docId), (x) => canRead(ctx, x, ix) && mayLinkTemplate(ctx, x));
  if (!canRead(ctx, d, ix)) return fail(ctx, msg('Document not found.'));
  if (d.typeCode !== TEMPLATE_TYPE) return fail(ctx, msg('Only a template (type FRM) has target types'));
  if (!mayLinkTemplate(ctx, d)) return fail(ctx, msg('Permission required'));
  const lock = lockOf(d);
  if (lock) return fail(ctx, LOCK_LABEL[lock]);
  if (d.version !== seen) return stale(ctx, seen === null ? null : await lastChangedBy(db, ctx, d.id));
  const codes = dedupe((Array.isArray(typeCodes) ? typeCodes : []).map(String)).sort();
  const res = await db.transaction(async (tx): Promise<ActionResult | { outdated: string | null } | null> => {
    const [cur] = await tx.select({ version: s.documents.version }).from(s.documents).where(eq(s.documents.id, d.id)).for('update');
    if (cur?.version !== seen) return { outdated: cur ? await lastChangedBy(tx, ctx, d.id) : null };
    const before = (await tx.select().from(s.templateTypes).where(eq(s.templateTypes.docId, d.id))).map((x) => x.typeCode).sort();
    // A type withdrawn from the register (inactive) is kept where it is set, never added.
    const bad = codes.find((c) => { const type = ctx.typeByCode.get(c); return !type || (!type.active && !before.includes(c)); });
    if (bad) return { ok: false, error: `${ctx.tr('Unknown or inactive type')} : ${bad}` };
    const changed = changes([['templateTypes', before, codes]]);
    if (!changed.length) return null;
    await tx.delete(s.templateTypes).where(eq(s.templateTypes.docId, d.id));
    if (codes.length) await tx.insert(s.templateTypes).values(codes.map((typeCode) => ({ docId: d.id, typeCode })));
    // The links are kept apart from the row: the record is dated as by a metadata edit, its version raised for the
    // dialogs open on it.
    await tx.update(s.documents).set({ modifiedAt: todayIso(), version: sql`${s.documents.version} + 1` }).where(eq(s.documents.id, d.id));
    await audit(tx, ctx.user.id, 'edit', d.id, d.revInForce ?? d.revWorking ?? '', null, { changes: changed, doc: { conf: d.conf, inForce: !!d.revInForce } });
    return null;
  });
  if (res && 'outdated' in res) return stale(ctx, res.outdated);
  if (res) return res;
  await refresh();
  return { ok: true, message: ctx.tr('Changes saved') };
}

// ── Periodic review ──────────────────────────────────────────────────────

/** Longest comment of a recorded review, kept in the journal. */
const REVIEW_COMMENT_MAX = 2000;

/**
 * Records the periodic review of a document (G36, point 13 of docs/reste-a-faire.md): its revision in force stays
 * applicable, and no revision is created. For its owner, its process owner and records managers, with the edit
 * permission (access.ts, mayRecordReview), on a document they can read, not locked, with a revision in force. Sets the
 * next review date: the day entered, after today, else the type's periodicity counted from today (lib/review.ts,
 * nextReviewDate). Journaled on the document as a whole, with the optional comment and the review date before → after.
 */
export async function recordReview(...args: Parameters<typeof recordReviewNow>): Promise<ActionResult> {
  return traceAction('recordReview', () => recordReviewNow(...args));
}
async function recordReviewNow(docId: string, next: string | null, comment = ''): Promise<ActionResult> {
  const ctx = await getCtx();
  const busy = throttled(ctx);
  if (busy) return busy;
  if (!ctx.can('edit')) return denied(ctx, 'edit');
  const note = typeof comment === 'string' ? comment.trim() : '';
  if (note.length > REVIEW_COMMENT_MAX) return { ok: false, error: ctx.tr('Comment too long: 2,000 characters at most.'), field: 'comment' };
  const entered = typeof next === 'string' && next.trim() ? next.trim() : null;
  const ix = await getAccessIndex(ctx);
  const db = await getDb();
  const res = await db.transaction(async (tx): Promise<{ err: string; field?: string } | { date: string }> => {
    const d = await lockDoc(tx, docId);
    // Access first: a document the user cannot see gives nothing away, not even its lock.
    if (!d || !canRead(ctx, d, ix)) return { err: msg('Document not found.') };
    if (!mayRecordReview(ctx, d)) return { err: msg('Review reserved to the document’s owner, its process owner and records managers.') };
    const lock = lockOf(d);
    if (lock) return { err: LOCK_LABEL[lock] };
    if (!d.revInForce) return { err: msg('Only a revision in force is reviewed periodically.') };
    const today = todayIso();
    const set = nextReviewDate(entered, today, ctx.typeByCode.get(d.typeCode)?.reviewMonths);
    if ('err' in set) return { err: set.err === 'date_malformed' ? 'date_malformed' : NEXT_REVIEW_ERROR_LABEL[set.err], field: 'next' };
    await tx.update(s.documents).set({ reviewDueAt: set.date, modifiedAt: today }).where(eq(s.documents.id, docId));
    // About the document as a whole and its revision in force: its readers see it, values included (D-14).
    const changed = changes([['reviewDueAt', d.reviewDueAt, set.date]]);
    await audit(tx, ctx.user.id, 'reviewed', docId, note, null, changed.length ? { changes: changed, doc: { conf: d.conf, inForce: true } } : null);
    return { date: set.date };
  });
  if ('err' in res) {
    const error = res.err === 'date_malformed' ? `${ctx.tr('Next review')} : ${ctx.tr(NEXT_REVIEW_ERROR_LABEL.date_malformed)}` : ctx.tr(res.err);
    return { ok: false, error, ...(res.field ? { field: res.field } : {}) };
  }
  await refresh();
  return { ok: true, message: `${ctx.tr('Review recorded: next review on')} ${fmtDate(res.date, ctx.lang)}` };
}

// ── Approval workflows ───────────────────────────────────────────────────

/**
 * Resolves a function to a person for this document: holder for the document's department, project or programme,
 * then the project or programme manager where relevant, then the group-level holder. Never someone excluded (author,
 * requester), never someone whose role cannot approve; someone not yet holding a step of the circuit when possible.
 */
async function resolveFunction(tx: Tx, ctx: Ctx, key: string, d: DocRow, excluded: Set<string>, taken: Set<string>, mayApprove: (id: string) => boolean): Promise<string | null> {
  const fn = ctx.functions.find((x) => x.key === key);
  if (!fn) return null;
  const holders = await tx.select().from(s.functionHolders).where(eq(s.functionHolders.functionKey, key));
  const scoped = fn.scope === 'department' ? d.department : fn.scope === 'project' ? d.projectCode : fn.scope === 'research' ? d.programCode : null;
  const candidates = [
    ...holders.filter((h) => scoped && h.scopeValue === scoped).map((h) => h.userId),
    ...(fn.scope === 'project' && d.projectCode && PROJECT_MANAGER_FUNCTIONS.includes(key) ? [ctx.projects.find((p) => p.code === d.projectCode)?.managerId] : []),
    ...(fn.scope === 'research' && d.programCode ? [ctx.programs.find((p) => p.code === d.programCode)?.managerId] : []),
    ...holders.filter((h) => !h.scopeValue).map((h) => h.userId),
  ].filter((u): u is string => !!u && !excluded.has(u) && mayApprove(u));
  return candidates.find((u) => !taken.has(u)) ?? candidates[0] ?? null;
}

/**
 * Starts the circuit of the document's type on the revision being drafted. Every check runs inside the transaction.
 * `base`: the last working version the dialog showed (as for an upload, lib/concurrency.ts): the circuit does not start
 * on a version uploaded since, which its requester has not seen.
 */
export async function requestValidation(...args: Parameters<typeof requestValidationNow>): Promise<ActionResult> {
  return traceAction('requestValidation', () => requestValidationNow(...args));
}
async function requestValidationNow(docId: string, effectiveAt: string | null, base: WorkingBase | null): Promise<ActionResult> {
  const ctx = await getCtx();
  const busy = throttled(ctx);
  if (busy) return busy;
  if (!ctx.can('edit')) return denied(ctx, 'edit');
  const seen = seenWorkingBase(base?.revisionId, base?.n);
  // Effective date: a real day, today or later (approveRevision moves it to the approval day if the circuit outlasts it).
  const effective = effectiveAt ? parseIsoDay(effectiveAt) : null;
  if (effectiveAt && (!effective || effective < todayIso())) return fail(ctx, msg('Invalid date: pick today or a later date.'));
  const ix = await getAccessIndex(ctx);
  const db = await getDb();

  type Res = { id: string } | { href: string } | { err: string; extra?: string } | { date: DateIssue } | { behind: ActionResult };
  const res = await db.transaction(async (tx): Promise<Res> => {
    const d = await lockDoc(tx, docId);
    if (!d || !canRead(ctx, d, ix)) return { err: msg('Document not found.') };
    if (!mayWorkOnDraft(ctx, d, ix)) return { err: msg('Permission required') };
    const lock = lockOf(d);
    if (lock) return { err: LOCK_LABEL[lock] };
    const active = await activeWorkflow(tx, docId);
    if (active) return { href: `/validations?f=active&r=${encodeURIComponent(active.id)}` };
    // A withdrawal waiting for Vigie: no circuit on a document that may be withdrawn.
    const [withdrawal] = await tx.select().from(s.changeRequests).where(and(eq(s.changeRequests.docId, docId), eq(s.changeRequests.kind, 'obsolescence'), inArray(s.changeRequests.status, ['submitted', 'accepted'])));
    if (withdrawal) return { err: msg('A request is already pending for this document.'), extra: withdrawal.id };
    const rev = await workingRevision(tx, docId);
    if (!rev || rev.status !== 'draft') return { err: msg('This revision is not a draft.') };
    // Only the holder of the modification starts its circuit (O-12).
    const notMine = notHolder(ctx, rev);
    if (notMine) return { err: notMine };
    const behind = await uploadBehind(tx, ctx, docId, rev, seen, 'validate');
    if (behind) return { behind };
    const versions = await tx.select().from(s.workingVersions).where(eq(s.workingVersions.revisionId, rev.id)).orderBy(desc(s.workingVersions.n));
    if (!versions.length) return { err: msg('Upload at least one working version before requesting approval.') };
    // Issue ≤ effect ≤ expiry: an effective date before the expiry; the first issue before the expiry and the review.
    const late = effectIssue(d, effective, todayIso());
    if (late) return { date: late };
    const type = ctx.typeByCode.get(d.typeCode);
    if (!type) return { err: msg('Something went wrong') };
    // A circuit without approval puts the revision in force at once: that is publishing.
    if (!type.circuit.length && !ctx.can('publish')) return { err: 'perm_publish' };

    // The author's step goes to the person who wrote the revision, whoever launches the circuit.
    const author = rev.modifierId ?? versions[0].authorId ?? d.ownerId;
    const excluded = await circuitExclusions(tx, d, rev, ctx.user.id);
    const mayApprove = await approverCheck(tx, ctx.users);
    const taken = new Set<string>();
    const steps: { functionKey: string | null; name: { fr: string; en: string }; assigneeId: string }[] = [
      { functionKey: null, name: { fr: 'Rédaction', en: 'Drafting' }, assigneeId: author },
    ];
    for (const key of type.circuit) {
      const fn = ctx.functions.find((x) => x.key === key);
      const who = await resolveFunction(tx, ctx, key, d, excluded, taken, mayApprove);
      if (!fn || !who) return { err: msg('No holder available for the function'), extra: fn ? (ctx.lang === 'fr' ? fn.labelFr : fn.labelEn) : key };
      taken.add(who);
      steps.push({ functionKey: key, name: { fr: fn.labelFr, en: fn.labelEn }, assigneeId: who });
    }
    const id = await nextWorkflowId(tx);
    const today = todayIso();
    await tx.insert(s.workflows).values({ id, docId, revisionId: rev.id, requesterId: ctx.user.id, due: addDays(today, 7), step: 1, createdAt: today });
    await tx.insert(s.workflowSteps).values(steps.map((st, idx) => ({ workflowId: id, idx, ...st, sign: false, date: idx === 0 ? today : null })));
    await tx.update(s.revisions).set({ status: 'in_review', effectiveAt: effective }).where(eq(s.revisions.id, rev.id));
    await audit(tx, ctx.user.id, 'request', docId, `${id} · ${rev.letter}`, rev.id);
    if (steps.length === 1) {
      // Circuit without approval (correspondence, photos…): approved as soon as it is requested.
      await tx.update(s.workflows).set({ outcome: 'approved', closedBy: ctx.user.id, closedAt: today }).where(eq(s.workflows.id, id));
      await approveRevision(tx, rev.id);
    } else {
      await refreshHeadline(tx, docId);
    }
    return { id };
  });
  if ('href' in res) return { ok: true, href: res.href };
  if ('behind' in res) return res.behind;
  if ('date' in res) return dateFail(ctx, res.date);
  if ('err' in res) return res.err === 'perm_publish' ? denied(ctx, 'publish') : fail(ctx, res.err, res.extra);
  await refresh();
  return { ok: true, href: `/validations?f=requested&r=${encodeURIComponent(res.id)}` };
}

/**
 * loadWorkflow inside a transaction that decides on the circuit: the row of its document locked first (lockDoc), then
 * the circuit read, so that two decisions on it (a double click, two approvers' tabs) or a decision and a change of the
 * document (archive, hold, withdrawal) never both act on what they read before the other committed.
 */
async function lockWorkflow(tx: Tx, id: string) {
  const [w] = await tx.select({ docId: s.workflows.docId }).from(s.workflows).where(eq(s.workflows.id, id));
  if (!w) return null;
  await lockDoc(tx, w.docId);
  return loadWorkflow(tx, id);
}

async function loadWorkflow(tx: Tx, id: string) {
  const [w] = await tx.select().from(s.workflows).where(eq(s.workflows.id, id));
  if (!w) return null;
  const steps = await tx.select().from(s.workflowSteps).where(eq(s.workflowSteps.workflowId, id)).orderBy(asc(s.workflowSteps.idx));
  return { w, steps };
}

/** Longest reason for rejecting or recalling a circuit. */
const REASON_MAX = 2000;

/** A rejection's or a recall's reason, trimmed: an error key when it is missing (`required`) or too long. */
function closingReason(raw: string, required: boolean): { why: string } | { err: string } {
  const why = raw.trim();
  if (required && !why) return { err: msg('A reason is required to reject.') };
  return why.length > REASON_MAX ? { err: msg('Reason too long: 2,000 characters at most.') } : { why };
}

/**
 * Approve or reject the current step. `expectedStep` is the step the user saw: a stale click never acts on a later step.
 * A rejection needs its `reason`, kept on the circuit, in its comments and in the journal.
 */
export async function decideStep(...args: Parameters<typeof decideStepNow>): Promise<ActionResult> {
  return traceAction('decideStep', () => decideStepNow(...args));
}
async function decideStepNow(workflowId: string, approve: boolean, expectedStep: number, reason = ''): Promise<ActionResult> {
  const ctx = await getCtx();
  const busy = throttled(ctx);
  if (busy) return busy;
  if (!ctx.screens.workflow) return fail(ctx, msg('The simulated role cannot access this screen.'));
  const motive = closingReason(reason, !approve);
  if ('err' in motive) return fail(ctx, motive.err);
  const { why } = motive;
  const db = await getDb();
  const err = await db.transaction(async (tx): Promise<string | null> => {
    const wf = await lockWorkflow(tx, workflowId);
    if (!wf) return msg('Document not found.');
    const { w, steps } = wf;
    if (w.outcome || w.step !== expectedStep) return msg('The workflow moved on in the meantime: the page has been refreshed.');
    const cur = steps[w.step];
    if (!cur || cur.assigneeId !== ctx.user.id) return msg('Permission required');
    if (!ctx.can('approve')) return 'perm_approve';
    const [doc] = await tx.select().from(s.documents).where(eq(s.documents.id, w.docId));
    if (!doc) return msg('Document not found.');
    const lock = lockOf(doc);
    if (lock) return LOCK_LABEL[lock];
    const [rev] = await tx.select().from(s.revisions).where(eq(s.revisions.id, w.revisionId));
    const today = todayIso();
    if (!rev || rev.status !== 'in_review') {
      // Stale workflow (its revision moved on): it is closed and the revision is left as it is.
      await tx.update(s.workflows).set({ outcome: 'rejected', closedBy: ctx.user.id, closedAt: today }).where(eq(s.workflows.id, w.id));
      return msg('The workflow moved on in the meantime: the page has been refreshed.');
    }
    // Holders and delegations may have changed since the launch: the author or requester never decides on the revision.
    if ((await circuitExclusions(tx, doc, rev, w.requesterId)).has(ctx.user.id)) return msg('The author or requester of a revision cannot approve it.');
    if (!approve) {
      await tx.update(s.workflows).set({ outcome: 'rejected', closedBy: ctx.user.id, closedAt: today, reason: why }).where(eq(s.workflows.id, w.id));
      await tx.update(s.revisions).set({ status: 'draft' }).where(and(eq(s.revisions.id, w.revisionId), eq(s.revisions.status, 'in_review')));
      await tx.insert(s.workflowComments).values({ workflowId: w.id, authorId: ctx.user.id, at: today, text: { fr: `Rejeté — révision renvoyée en rédaction. Motif : ${why}`, en: `Rejected — revision sent back to drafting. Reason: ${why}` } });
      // The entry follows the revision (D-14): outside the drafting circle, its reason shows once that revision is in force.
      await audit(tx, ctx.user.id, 'reject', w.docId, `${w.id} · ${why}`, w.revisionId);
      await refreshHeadline(tx, w.docId);
      return null;
    }
    const step = w.step + 1;
    const last = step >= steps.length;
    // The last approval puts the revision in force (or schedules it): the matrix's "publish" permission.
    if (last && !ctx.can('publish')) return 'perm_publish';
    await tx.update(s.workflowSteps).set({ date: today }).where(and(eq(s.workflowSteps.workflowId, w.id), eq(s.workflowSteps.idx, cur.idx)));
    await audit(tx, ctx.user.id, cur.sign ? 'sign' : 'approve', w.docId, w.id, w.revisionId);
    await tx.update(s.workflows).set(last ? { step, outcome: 'approved', closedBy: ctx.user.id, closedAt: today } : { step }).where(eq(s.workflows.id, w.id));
    if (last) await approveRevision(tx, w.revisionId);
    return null;
  });
  if (err) return err === 'perm_approve' ? denied(ctx, 'approve') : err === 'perm_publish' ? denied(ctx, 'publish') : fail(ctx, err);
  await refresh();
  return { ok: true };
}

/**
 * Recalls a running circuit before its last approval (docs/modele-cible.md §6): its requester or a records manager
 * (access.ts, mayRecall), on a document not locked. The circuit ends « Rappelé » and the revision goes back to drafting;
 * its approvers leave the drafting circle (D-14). `expectedStep` is the step the user saw: a circuit that moved on, or
 * ended, since is left alone. `reason` is optional.
 */
export async function recallValidation(...args: Parameters<typeof recallValidationNow>): Promise<ActionResult> {
  return traceAction('recallValidation', () => recallValidationNow(...args));
}
async function recallValidationNow(workflowId: string, expectedStep: number, reason = ''): Promise<ActionResult> {
  const ctx = await getCtx();
  const busy = throttled(ctx);
  if (busy) return busy;
  const motive = closingReason(reason, false);
  if ('err' in motive) return fail(ctx, motive.err);
  const { why } = motive;
  if (!ctx.can('edit')) return denied(ctx, 'edit');
  const ix = await getAccessIndex(ctx);
  const db = await getDb();
  const err = await db.transaction(async (tx): Promise<string | null> => {
    const wf = await lockWorkflow(tx, workflowId);
    if (!wf) return msg('Document not found.');
    const { w } = wf;
    const [[d], [rev]] = await Promise.all([
      tx.select().from(s.documents).where(eq(s.documents.id, w.docId)),
      tx.select().from(s.revisions).where(eq(s.revisions.id, w.revisionId)),
    ]);
    // Same rule as listWorkflows: a document the user cannot read, or a revision outside their view, gives nothing away.
    if (!d || !rev || !canRead(ctx, d, ix) || !readerMaySeeRevision(inDraftingCircle(ctx, d, ix), rev.status)) return msg('Document not found.');
    if (w.outcome || w.step !== expectedStep) return msg('The workflow moved on in the meantime: the page has been refreshed.');
    if (!mayRecall(ctx, w, d, ix)) return msg('Permission required');
    const lock = lockOf(d);
    if (lock) return LOCK_LABEL[lock];
    const today = todayIso();
    await tx.update(s.workflows).set({ outcome: 'recalled', closedBy: ctx.user.id, closedAt: today, reason: why || null }).where(eq(s.workflows.id, w.id));
    await tx.update(s.revisions).set({ status: 'draft' }).where(and(eq(s.revisions.id, w.revisionId), eq(s.revisions.status, 'in_review')));
    const text = why
      ? { fr: `Demande rappelée — révision renvoyée en rédaction. Motif : ${why}`, en: `Request recalled — revision sent back to drafting. Reason: ${why}` }
      : { fr: 'Demande rappelée — révision renvoyée en rédaction.', en: 'Request recalled — revision sent back to drafting.' };
    await tx.insert(s.workflowComments).values({ workflowId: w.id, authorId: ctx.user.id, at: today, text });
    await audit(tx, ctx.user.id, 'recall', w.docId, why ? `${w.id} · ${why}` : w.id, w.revisionId);
    await refreshHeadline(tx, w.docId);
    return null;
  });
  if (err) return fail(ctx, err);
  await refresh();
  return { ok: true };
}

/** Hands the current step to someone else. `expectedStep` is the step the user saw, as for decideStep. */
export async function delegateStep(...args: Parameters<typeof delegateStepNow>): Promise<ActionResult> {
  return traceAction('delegateStep', () => delegateStepNow(...args));
}
async function delegateStepNow(workflowId: string, toUserId: string, expectedStep: number): Promise<ActionResult> {
  const ctx = await getCtx();
  const busy = throttled(ctx);
  if (busy) return busy;
  if (!ctx.screens.workflow) return fail(ctx, msg('The simulated role cannot access this screen.'));
  const db = await getDb();
  const err = await db.transaction(async (tx): Promise<string | null> => {
    const wf = await lockWorkflow(tx, workflowId);
    if (!wf) return msg('Document not found.');
    if (wf.w.outcome || wf.w.step !== expectedStep) return msg('The workflow moved on in the meantime: the page has been refreshed.');
    const cur = wf.steps[wf.w.step];
    if (!cur || cur.assigneeId !== ctx.user.id) return msg('Permission required');
    const [doc] = await tx.select().from(s.documents).where(eq(s.documents.id, wf.w.docId));
    const [rev] = await tx.select().from(s.revisions).where(eq(s.revisions.id, wf.w.revisionId));
    if (!doc || !rev) return msg('Document not found.');
    // A frozen document freezes its circuit too.
    const lock = lockOf(doc);
    if (lock) return LOCK_LABEL[lock];
    const to = ctx.users.get(toUserId);
    if (!to || to.isSystem || to.id === ctx.user.id) return msg('Something went wrong');
    if ((await circuitExclusions(tx, doc, rev, wf.w.requesterId)).has(to.id)) return msg('The author or requester of a revision cannot approve it.');
    if (!(await approverCheck(tx, ctx.users))(to.id)) return msg('This person cannot approve with their default role.');
    await tx.update(s.workflowSteps).set({ assigneeId: to.id }).where(and(eq(s.workflowSteps.workflowId, workflowId), eq(s.workflowSteps.idx, cur.idx)));
    // The detail keeps the step's French name: the approval record reads it (lib/approval.ts parseDelegation).
    await audit(tx, ctx.user.id, 'delegate', wf.w.docId, `${workflowId} · ${loc(cur.name, 'fr')} → ${to.name}`, rev.id, { text: { code: 'step_delegated', params: { wf: workflowId, step: localized(cur.name), to: to.name } } });
    return null;
  });
  if (err) return fail(ctx, err);
  await refresh();
  return { ok: true };
}

/**
 * Hands the current step of a running circuit to someone else, for a records manager who does not hold it (a step left
 * with an absent person, point 19 of docs/reste-a-faire.md): delegateStep's checks (not locked, a person who may approve
 * with their default role, never the requester, the author or the authors of the working versions), and someone else
 * than its holder. `expectedStep` is the step the manager saw: a circuit that moved on since is left alone. Journaled on
 * the revision ('reassign', D-14), as a delegation.
 */
export async function reassignStep(...args: Parameters<typeof reassignStepNow>): Promise<ActionResult> {
  return traceAction('reassignStep', () => reassignStepNow(...args));
}
async function reassignStepNow(workflowId: string, toUserId: string, expectedStep: number): Promise<ActionResult> {
  const ctx = await getCtx();
  const busy = throttled(ctx);
  if (busy) return busy;
  if (!mayReassignStep(ctx)) return fail(ctx, msg('The simulated role cannot access this screen.'));
  if (typeof workflowId !== 'string' || typeof toUserId !== 'string') return fail(ctx);
  const db = await getDb();
  const err = await db.transaction(async (tx): Promise<string | null> => {
    const wf = await lockWorkflow(tx, workflowId);
    if (!wf) return msg('Document not found.');
    if (wf.w.outcome || wf.w.step !== expectedStep) return msg('The workflow moved on in the meantime: the page has been refreshed.');
    const cur = wf.steps[wf.w.step];
    if (!cur) return msg('The workflow moved on in the meantime: the page has been refreshed.');
    const [doc] = await tx.select().from(s.documents).where(eq(s.documents.id, wf.w.docId));
    const [rev] = await tx.select().from(s.revisions).where(eq(s.revisions.id, wf.w.revisionId));
    if (!doc || !rev) return msg('Document not found.');
    const lock = lockOf(doc);
    if (lock) return LOCK_LABEL[lock];
    const to = ctx.users.get(toUserId);
    if (!to || to.isSystem || to.id === cur.assigneeId) return msg('Something went wrong');
    if ((await circuitExclusions(tx, doc, rev, wf.w.requesterId)).has(to.id)) return msg('The author or requester of a revision cannot approve it.');
    if (!(await approverCheck(tx, ctx.users))(to.id)) return msg('This person cannot approve with their default role.');
    await tx.update(s.workflowSteps).set({ assigneeId: to.id }).where(and(eq(s.workflowSteps.workflowId, workflowId), eq(s.workflowSteps.idx, cur.idx)));
    await audit(tx, ctx.user.id, 'reassign', wf.w.docId, `${workflowId} · ${loc(cur.name, 'fr')} : ${ctx.userName(cur.assigneeId)} → ${to.name}`, rev.id, { text: { code: 'step_reassigned', params: { wf: workflowId, step: localized(cur.name), from: ctx.userName(cur.assigneeId), to: to.name } } });
    return null;
  });
  if (err) return fail(ctx, err);
  await refresh();
  return { ok: true, message: ctx.tr('Step reassigned.') };
}

export async function addComment(...args: Parameters<typeof addCommentNow>): Promise<ActionResult> {
  return traceAction('addComment', () => addCommentNow(...args));
}
async function addCommentNow(workflowId: string, text: string): Promise<ActionResult> {
  const ctx = await getCtx();
  const busy = throttled(ctx);
  if (busy) return busy;
  const body = text.trim();
  if (!body) return fail(ctx);
  if (!ctx.screens.workflow) return fail(ctx, msg('The simulated role cannot access this screen.'));
  const db = await getDb();
  const wf = await loadWorkflow(db, workflowId);
  if (!wf) return fail(ctx, msg('Document not found.'));
  // Same rule as listWorkflows: a document the user cannot read, or a revision outside their view (D-14), gives nothing away.
  const [[d], [rev], ix] = await Promise.all([
    db.select().from(s.documents).where(eq(s.documents.id, wf.w.docId)),
    db.select({ status: s.revisions.status }).from(s.revisions).where(eq(s.revisions.id, wf.w.revisionId)),
    getAccessIndex(ctx),
  ]);
  if (!d || !canRead(ctx, d, ix) || !readerMaySeeRevision(inDraftingCircle(ctx, d, ix), rev?.status)) return fail(ctx, msg('Document not found.'));
  if (!followsCircuit(ctx, wf.w, wf.steps)) return fail(ctx, msg('Permission required'));
  await db.transaction(async (tx) => {
    await tx.insert(s.workflowComments).values({ workflowId, authorId: ctx.user.id, at: todayIso(), text: body.slice(0, 2000) });
    // The entry names the circuit, not the text: the comment stays readable where it was written. The circuit's
    // revision decides who reads the entry (D-14).
    await audit(tx, ctx.user.id, 'comment', wf.w.docId, workflowId, wf.w.revisionId);
  });
  await refresh();
  return { ok: true };
}

// ── Change requests (Vigie) ──────────────────────────────────────────────

/**
 * Asks Vigie for a change (ECR) or the withdrawal of a document in force. Needs the edit permission and a document the
 * user can see: a hidden document answers "not found" before anything about its state. A change may be asked while a
 * revision is open (D-26): once accepted, it waits for that revision or is grafted onto it. A withdrawal may propose
 * the document that replaces this one (`replacementId`, optional): an active document the requester may read, which
 * becomes « remplacé par » once the withdrawal applies (lib/lifecycle.ts implementChange); one they may not read is
 * answered as one that does not exist.
 */
export async function requestChange(...args: Parameters<typeof requestChangeNow>): Promise<ActionResult> {
  return traceAction('requestChange', () => requestChangeNow(...args));
}
async function requestChangeNow(docId: string, kind: 'modification' | 'obsolescence', reason: string, description: string, replacementId: string | null = null): Promise<ActionResult> {
  const ctx = await getCtx();
  const busy = throttled(ctx);
  if (busy) return busy;
  const why = reason.trim();
  const replacement = typeof replacementId === 'string' && replacementId.trim() ? replacementId.trim() : null;
  if (!why || (kind !== 'modification' && kind !== 'obsolescence') || (replacement && kind !== 'obsolescence')) return fail(ctx);
  if (!ctx.can('edit')) return denied(ctx, 'edit');
  const ix = await getAccessIndex(ctx);
  const db = await getDb();
  type Out = { err: string; extra?: string; field?: string } | { id: string };
  const res = await db.transaction(async (tx): Promise<Out> => {
    const d = await lockDoc(tx, docId);
    if (!d || !canRead(ctx, d, ix)) return { err: msg('Document not found.') };
    // A record has no revision to come nor a withdrawal of its own: Cursus removes or destroys it (lib/records.ts).
    if (isRecordType(d.typeCode)) return { err: msg('Personnel file record kept by Cursus: it is not changed in Codex.') };
    const lock = lockOf(d);
    if (lock) return { err: LOCK_LABEL[lock] };
    if (!d.revInForce) return { err: msg('Only a document in force can be the subject of a change or withdrawal request.') };
    const [pending] = await tx.select().from(s.changeRequests).where(and(eq(s.changeRequests.docId, docId), inArray(s.changeRequests.status, ['submitted', 'accepted'])));
    if (pending) return { err: msg('A request is already pending for this document.'), extra: pending.id };
    if (kind === 'modification') {
      // One modification at a time (O-12): none is asked while a revision is open. Its holder is named to the drafting
      // circle only (D-14); others learn only that one is in progress.
      const open = await workingRevision(tx, docId);
      if (open) {
        const circle = inDraftingCircle(ctx, d, ix);
        return { err: modificationInProgressText(ctx.tr, circle ? open : null, circle && open.holderId ? ctx.userName(open.holderId) : null) };
      }
    }
    if (replacement) {
      const [r] = await tx.select().from(s.documents).where(eq(s.documents.id, replacement));
      const issue = replacementIssue(docId, r && canRead(ctx, r, ix) ? r : null);
      if (issue) return { err: LINK_ISSUE_LABEL[issue], field: 'replacement' };
    }
    const id = await submitChange(tx, { kind, docId, requesterId: ctx.user.id, reason: why.slice(0, 300), description: description.trim().slice(0, 4000), replacementId: replacement });
    await audit(tx, ctx.user.id, kind === 'modification' ? 'ecr' : 'obsolete', docId, id);
    return { id };
  }).catch((err: unknown): Out => {
    // Vigie refused it (D-31): nothing was transmitted, nothing is kept in Codex.
    if (err instanceof VigieError) return err.reason === 'invalid' ? { err: msg('Request not sent: Vigie refused it'), extra: err.message } : { err: err.reason === 'refused' ? msg('Request not sent: Vigie does not recognise Codex as a caller. Report it to IT.') : msg('Request not sent: the number Vigie gave already names a request in Codex. Report it to IT'), extra: err.reason === 'taken' ? err.message : undefined };
    throw err;
  });
  if ('err' in res) return res.field ? { ok: false, error: ctx.tr(res.err), field: res.field } : fail(ctx, res.err, res.extra);
  await refresh();
  return { ok: true, message: `${ctx.tr('Request sent to Vigie')} : ${res.id}` };
}

/**
 * Simulates Vigie's decision while no Vigie endpoint is configured (records managers only); same rules as the webhook:
 * an acceptance on a locked document, or of a change while a revision is open, is recorded and applies later, and the
 * designated author must be able to draft the document.
 */
export async function simulateVigieDecision(...args: Parameters<typeof simulateVigieDecisionNow>): Promise<ActionResult> {
  return traceAction('simulateVigieDecision', () => simulateVigieDecisionNow(...args));
}
async function simulateVigieDecisionNow(id: string, accepted: boolean, modifierId: string | null): Promise<ActionResult> {
  const ctx = await getCtx();
  const busy = throttled(ctx);
  if (busy) return busy;
  if (!ctx.seesAll) return fail(ctx, msg('Decision reserved to Vigie (simulation: records manager).'));
  const modifier = modifierId ? ctx.users.get(modifierId) : null;
  if (modifierId && (!modifier || modifier.isSystem)) return fail(ctx);
  const db = await getDb();
  if (!(await vigieSimulated(db))) return fail(ctx, msg('Decision reserved to Vigie (simulation: records manager).'));
  const res = await db.transaction((tx) => applyChangeDecision(tx, id, { accepted, ecoRef: accepted ? id.replace(/^ECR/, 'ECO') : null, modifierId }, 'vigie'));
  if ('error' in res) return fail(ctx, CHANGE_DECISION_ERROR_LABEL[res.error], res.error === 'modifier_not_allowed' ? modifier?.name : undefined);
  await refresh();
  // Records managers belong to every drafting circle: the open revision may be named (D-14).
  return res.status === 'accepted' ? { ok: true, message: `${ctx.tr('Vigie decision accepted, pending application')} : ${decisionWaitL(ctx.tr, res)}.` } : { ok: true };
}

/**
 * Grafts a change Vigie accepted while a revision was open onto that revision (D-26), instead of waiting for it to enter
 * into force: the revision keeps its author and also carries the change order; the request becomes 'implemented',
 * linked to it. Only while that revision is drafted and the document is not locked (in review or approved, grafting
 * would mean running the circuit again: the change waits). For a records manager or the author of the open revision
 * (its designated modifier, else the owner), with the edit permission, on a document they can read.
 */
export async function graftChange(...args: Parameters<typeof graftChangeNow>): Promise<ActionResult> {
  return traceAction('graftChange', () => graftChangeNow(...args));
}
async function graftChangeNow(requestId: string): Promise<ActionResult> {
  const ctx = await getCtx();
  const busy = throttled(ctx);
  if (busy) return busy;
  if (!ctx.can('edit')) return denied(ctx, 'edit');
  const ix = await getAccessIndex(ctx);
  const db = await getDb();
  const res = await db.transaction(async (tx): Promise<{ err: string } | { ref: string; letter: string }> => {
    const [asked] = await tx.select({ docId: s.changeRequests.docId }).from(s.changeRequests).where(eq(s.changeRequests.id, requestId));
    // The document locked first, then the request read: a Vigie decision or another graft on it has committed by then.
    const d = asked ? await lockDoc(tx, asked.docId) : undefined;
    const [req] = d ? await tx.select().from(s.changeRequests).where(eq(s.changeRequests.id, requestId)) : [];
    if (!req || !d || !canRead(ctx, d, ix)) return { err: msg('Document not found.') };
    // Locked against a concurrent validation request: a revision is grafted onto while drafted, never once in review.
    const [rev] = await tx.select().from(s.revisions).where(and(eq(s.revisions.docId, d.id), inArray(s.revisions.status, ['draft', 'in_review', 'approved']))).for('update');
    const author = rev ? rev.modifierId ?? d.ownerId : null;
    // Outside the drafting circle nothing tells whether a revision is open (D-14): the same refusal either way.
    if (!(ctx.seesAll || (author && author === ctx.user.id))) return { err: msg('Permission required') };
    if (req.kind !== 'modification' || req.status !== 'accepted' || !rev) return { err: msg('No accepted change waiting to be grafted onto a revision in progress.') };
    const lock = lockOf(d);
    if (lock) return { err: LOCK_LABEL[lock] };
    if (rev.status !== 'draft') return { err: msg('The revision in progress is under review or approved: the change can no longer be grafted onto it. It will open the next revision upon entry into force of the revision in progress.') };
    const ref = req.ecoRef ?? req.id;
    // The request shows who actually writes the change, as for one Vigie's author could no longer draft (lib/lifecycle.ts).
    const [done] = await tx.update(s.changeRequests).set({ status: 'implemented', revisionId: rev.id, modifierId: author }).where(and(eq(s.changeRequests.id, req.id), eq(s.changeRequests.status, 'accepted'))).returning();
    if (!done) return { err: msg('No accepted change waiting to be grafted onto a revision in progress.') };
    // Vigie's designated author, when someone else writes the revision, is named in the journal: never set aside silently.
    const named = req.modifierId && req.modifierId !== author ? ` · ${ctx.userName(req.modifierId)} → ${ctx.userName(author)}` : '';
    // Tied to the revision: outside the drafting circle, the entry shows once the revision is in force (D-14).
    await audit(tx, ctx.user.id, 'graft', d.id, `${ref} → ${rev.letter}${named}`, rev.id);
    return { ref, letter: rev.letter };
  });
  if ('err' in res) return fail(ctx, res.err);
  await refresh();
  return { ok: true, message: `${ctx.tr('Change grafted onto the revision in progress')} : ${res.ref} → ${res.letter}` };
}

// ── Modification held by one person (O-12, lib/modification.ts) ──────────

type HoldOut = { err: string } | { letter: string; holder?: string };

/**
 * The document and its open revision, rows locked, for an action on the modification in progress: a document the user
 * cannot read is not found; outside the drafting circle no modification is known (D-14); a locked document does not
 * change. `rev` is the open revision (one at most, index revisions_one_open).
 */
async function heldModification(tx: Tx, ctx: Ctx, ix: Awaited<ReturnType<typeof getAccessIndex>>, docId: string): Promise<{ err: string } | { d: DocRow; rev: typeof s.revisions.$inferSelect }> {
  if (typeof docId !== 'string' || !docId) return { err: msg('Document not found.') };
  const d = await lockDoc(tx, docId);
  if (!d || !canRead(ctx, d, ix)) return { err: msg('Document not found.') };
  if (!inDraftingCircle(ctx, d, ix)) return { err: msg('Permission required') };
  const lock = lockOf(d);
  if (lock) return { err: LOCK_LABEL[lock] };
  const [rev] = await tx.select().from(s.revisions).where(and(eq(s.revisions.docId, d.id), inArray(s.revisions.status, ['draft', 'in_review', 'approved']))).for('update');
  if (!rev) return { err: msg('No modification in progress on this document.') };
  return { d, rev };
}

function holdReason(raw: unknown, required: boolean): { why: string } | { err: string } {
  const why = typeof raw === 'string' ? raw.trim().slice(0, HOLD_REASON_MAX) : '';
  return required && !why ? { err: msg('Give the reason.') } : { why };
}

/**
 * « Prendre la modification » : a member of the drafting circle who may work on the draft and upload takes the
 * modification nobody holds (released by its holder, or by a records manager). Journaled on the revision.
 */
export async function takeModification(...args: Parameters<typeof takeModificationNow>): Promise<ActionResult> {
  return traceAction('takeModification', () => takeModificationNow(...args));
}
async function takeModificationNow(docId: string): Promise<ActionResult> {
  const ctx = await getCtx();
  const busy = throttled(ctx);
  if (busy) return busy;
  if (!ctx.can('upload')) return denied(ctx, 'upload');
  const ix = await getAccessIndex(ctx);
  const db = await getDb();
  const res = await db.transaction(async (tx): Promise<HoldOut> => {
    const found = await heldModification(tx, ctx, ix, docId);
    if ('err' in found) return found;
    const { d, rev } = found;
    if (!holdActions({ userId: ctx.user.id, recordsManager: ctx.seesAll, mayWork: mayWorkOnDraft(ctx, d, ix), mayUpload: true }, rev, !!d.revInForce).take) {
      if (rev.holderId) return { err: notHolder(ctx, rev) ?? msg('You already hold this modification.') };
      return { err: mayWorkOnDraft(ctx, d, ix) ? msg('This revision is not a draft.') : msg('Permission required') };
    }
    await tx.update(s.revisions).set({ holderId: ctx.user.id, heldSince: new Date().toISOString() }).where(and(eq(s.revisions.id, rev.id), isNull(s.revisions.holderId)));
    await audit(tx, ctx.user.id, 'mod_take', d.id, rev.letter, rev.id);
    return { letter: rev.letter };
  });
  if ('err' in res) return fail(ctx, res.err);
  await refresh();
  return { ok: true, message: ctx.tr('You hold the modification of revision {letter}.', { letter: res.letter }) };
}

/**
 * « Libérer la modification » : its holder lets it go (reason optional), or a records manager forces its release
 * (reason required, journaled with the holder set aside). Nobody holds it afterwards: a member of the drafting circle
 * takes it (takeModification). The revision and its working versions do not change.
 */
export async function releaseModification(...args: Parameters<typeof releaseModificationNow>): Promise<ActionResult> {
  return traceAction('releaseModification', () => releaseModificationNow(...args));
}
async function releaseModificationNow(docId: string, reason = ''): Promise<ActionResult> {
  const ctx = await getCtx();
  const busy = throttled(ctx);
  if (busy) return busy;
  const ix = await getAccessIndex(ctx);
  const db = await getDb();
  const res = await db.transaction(async (tx): Promise<HoldOut> => {
    const found = await heldModification(tx, ctx, ix, docId);
    if ('err' in found) return found;
    const { d, rev } = found;
    const may = holdActions({ userId: ctx.user.id, recordsManager: ctx.seesAll, mayWork: mayWorkOnDraft(ctx, d, ix), mayUpload: ctx.can('upload') }, rev, !!d.revInForce);
    if (!may.release && !may.force) return { err: rev.holderId ? msg('Release reserved to the holder of the modification and to records managers.') : msg('Nobody holds this modification.') };
    const r = holdReason(reason, !may.release);
    if ('err' in r) return r;
    const holder = ctx.userName(rev.holderId!);
    await tx.update(s.revisions).set({ holderId: null, heldSince: null }).where(and(eq(s.revisions.id, rev.id), eq(s.revisions.holderId, rev.holderId!)));
    await audit(tx, ctx.user.id, may.release ? 'mod_release' : 'mod_force', d.id, [rev.letter, ...(may.release ? [] : [holder]), ...(r.why ? [r.why] : [])].join(' · '), rev.id);
    return { letter: rev.letter, holder };
  });
  if ('err' in res) return fail(ctx, res.err);
  await refresh();
  return { ok: true, message: ctx.tr('Modification of revision {letter} released.', { letter: res.letter }) };
}

/**
 * « Abandonner la modification » : its holder or a records manager cancels the revision being drafted, with a reason,
 * when a revision is in force (the first revision of a document is not abandoned: the document would have none). Its
 * working versions stay kept (D-12); a change Vigie accepted meanwhile then opens the next revision (D-26).
 */
export async function cancelModification(...args: Parameters<typeof cancelModificationNow>): Promise<ActionResult> {
  return traceAction('cancelModification', () => cancelModificationNow(...args));
}
async function cancelModificationNow(docId: string, reason: string): Promise<ActionResult> {
  const ctx = await getCtx();
  const busy = throttled(ctx);
  if (busy) return busy;
  if (!ctx.can('edit')) return denied(ctx, 'edit');
  const r = holdReason(reason, true);
  if ('err' in r) return fail(ctx, r.err);
  const ix = await getAccessIndex(ctx);
  const db = await getDb();
  const res = await db.transaction(async (tx): Promise<HoldOut> => {
    const found = await heldModification(tx, ctx, ix, docId);
    if ('err' in found) return found;
    const { d, rev } = found;
    if (!d.revInForce) return { err: msg('The first revision of a document is not abandoned: a document needs one revision.') };
    if (rev.status !== 'draft') return { err: msg('This revision is not a draft.') };
    const may = holdActions({ userId: ctx.user.id, recordsManager: ctx.seesAll, mayWork: mayWorkOnDraft(ctx, d, ix), mayUpload: ctx.can('upload') }, rev, true);
    if (!may.cancel) return { err: msg('Abandoning a modification is reserved to its holder and to records managers.') };
    await tx.update(s.revisions).set({ status: 'cancelled', holderId: null, heldSince: null }).where(and(eq(s.revisions.id, rev.id), eq(s.revisions.status, 'draft')));
    await tx.update(s.documents).set({ modifiedAt: todayIso() }).where(eq(s.documents.id, d.id));
    await audit(tx, ctx.user.id, 'mod_cancel', d.id, `${rev.letter} · ${r.why}`, rev.id);
    await refreshHeadline(tx, d.id);
    // A change Vigie accepted while this revision was open opens the next one (D-26).
    await applyPendingDecision(tx, d.id);
    return { letter: rev.letter };
  });
  if ('err' in res) return fail(ctx, res.err);
  await refresh();
  return { ok: true, message: ctx.tr('Modification of revision {letter} abandoned.', { letter: res.letter }) };
}

// ── Links between documents ──────────────────────────────────────────────

/**
 * Links `docId` to `otherId` from its record (point 16 of docs/reste-a-faire.md): `rel` says what `docId` is to the
 * other, « remplace », « remplacé par » or « voir aussi ». A link shows on both records, and « remplacé par » in the band
 * of a withdrawn document: the user must have the rights on both ends (access.ts mayEditLinks: their owner, or a
 * records manager, with the edit permission), on two documents they may read (one they may not is answered as one that
 * does not exist). Only a document Vigie withdrew is replaced, by an active one (lib/links.ts linkIssue, D-17); a legal
 * hold on either freezes their links. One link per pair, journaled on both documents.
 */
export async function addDocLink(...args: Parameters<typeof addDocLinkNow>): Promise<ActionResult> {
  return traceAction('addDocLink', () => addDocLinkNow(...args));
}
async function addDocLinkNow(docId: string, rel: string, otherId: string): Promise<ActionResult> {
  const ctx = await getCtx();
  const busy = throttled(ctx);
  if (busy) return busy;
  if (!isLinkRel(rel)) return fail(ctx);
  if (!ctx.can('edit')) return denied(ctx, 'edit');
  const other = typeof otherId === 'string' ? otherId.trim() : '';
  const ix = await getAccessIndex(ctx);
  const db = await getDb();
  const res = await db.transaction(async (tx): Promise<{ err: string; field?: string } | { ok: true }> => {
    // Both ends locked, in the order of their IDs: the link rules read their state (withdrawn, active, held).
    const locked = await lockDocs(tx, other ? [docId, other] : [docId]);
    const d = locked.find((x) => x.id === docId);
    if (!d || !canRead(ctx, d, ix)) return { err: msg('Document not found.') };
    if (!mayEditLinks(ctx, d)) return { err: msg('A link is added or removed by the owner of both documents or by a records manager.') };
    const o = other ? locked.find((x) => x.id === other) : undefined;
    if (!o || !canRead(ctx, o, ix)) return { err: msg('Linked document not found.'), field: 'other' };
    if (!mayEditLinks(ctx, o)) return { err: msg('A link is added or removed by the owner of both documents or by a records manager.'), field: 'other' };
    if (d.legalHold || o.legalHold) return { err: msg('Document under legal hold: its links do not change.') };
    const issue = linkIssue(rel, d, o, !!(await linkBetween(tx, d.id, o.id)));
    // What the record's document is to the other is the kind chosen; the other end is the document chosen.
    const onRel = issue === 'link_not_withdrawn' || (issue === 'link_replacer_inactive' && rel === 'replaces');
    if (issue) return { err: LINK_ISSUE_LABEL[issue], field: onRel ? 'rel' : 'other' };
    if (!(await addLink(tx, storedLink(d.id, rel, o.id), ctx.user.id))) return { err: msg('These two documents are already linked.'), field: 'other' };
    return { ok: true };
  });
  if ('err' in res) return { ok: false, error: ctx.tr(res.err), ...(res.field ? { field: res.field } : {}) };
  await refresh();
  return { ok: true, message: ctx.tr('Link added') };
}

/**
 * Removes a link from the record of `docId`, one of its ends: same rights as addDocLink, on both documents (the owner
 * of a replacement does not take « remplacé par » off a document withdrawn by Vigie that is not theirs), and a legal
 * hold on either freezes it. A link to a document the user may not read is not shown to them, and is answered as one
 * that does not exist. Journaled on both.
 */
export async function removeDocLink(...args: Parameters<typeof removeDocLinkNow>): Promise<ActionResult> {
  return traceAction('removeDocLink', () => removeDocLinkNow(...args));
}
async function removeDocLinkNow(docId: string, linkId: number): Promise<ActionResult> {
  const ctx = await getCtx();
  const busy = throttled(ctx);
  if (busy) return busy;
  if (!ctx.can('edit')) return denied(ctx, 'edit');
  const ix = await getAccessIndex(ctx);
  const db = await getDb();
  const res = await db.transaction(async (tx): Promise<{ err: string } | { ok: true }> => {
    // Both ends locked, in the order of their IDs (the other end read from the link first), then read.
    const [seen] = Number.isInteger(linkId) ? await tx.select().from(s.documentLinks).where(eq(s.documentLinks.id, linkId)) : [];
    const ends = seen && (seen.sourceId === docId || seen.targetId === docId) ? [docId, otherEnd(seen, docId)] : [docId];
    const locked = await lockDocs(tx, ends);
    const d = locked.find((x) => x.id === docId);
    if (!d || !canRead(ctx, d, ix)) return { err: msg('Document not found.') };
    const [l] = seen ? await tx.select().from(s.documentLinks).where(eq(s.documentLinks.id, seen.id)) : [];
    const o = l && (l.sourceId === d.id || l.targetId === d.id) ? locked.find((x) => x.id === otherEnd(l, d.id)) : undefined;
    if (!l || !o || !canRead(ctx, o, ix)) return { err: msg('Linked document not found.') };
    if (!mayEditLinks(ctx, d) || !mayEditLinks(ctx, o)) return { err: msg('A link is added or removed by the owner of both documents or by a records manager.') };
    if (d.legalHold || o.legalHold) return { err: msg('Document under legal hold: its links do not change.') };
    const [gone] = await tx.delete(s.documentLinks).where(eq(s.documentLinks.id, l.id)).returning();
    if (!gone) return { err: msg('Linked document not found.') };
    await journalLink(tx, 'unlink', gone, ctx.user.id);
    return { ok: true };
  });
  if ('err' in res) return fail(ctx, res.err);
  await refresh();
  return { ok: true, message: ctx.tr('Link removed') };
}

// ── Retention ────────────────────────────────────────────────────────────

/** Documents among `ids` the user can see; the others are treated as if they did not exist. */
async function visibleDocs(tx: Tx, ctx: Ctx, ids: string[]) {
  const ix = await getAccessIndex(ctx);
  const docs = ids.length ? await tx.select().from(s.documents).where(inArray(s.documents.id, ids)) : [];
  return docs.filter((d) => canRead(ctx, d, ix));
}

export async function archiveDocuments(...args: Parameters<typeof archiveDocumentsNow>): Promise<ActionResult> {
  return traceAction('archiveDocuments', () => archiveDocumentsNow(...args));
}
async function archiveDocumentsNow(ids: string[]): Promise<ActionResult> {
  const ctx = await getCtx();
  const busy = throttled(ctx);
  if (busy) return busy;
  if (!ctx.can('archive') || !ctx.screens.retention) return denied(ctx, 'archive');
  const db = await getDb();
  const docs = await visibleDocs(db, ctx, ids);
  const skipped = await db.transaction(async (tx) => {
    const today = todayIso();
    let skipped = 0;
    // Every document locked first, in the order of their IDs, then each read again.
    const locked = new Map((await lockDocs(tx, docs.map((d) => d.id))).map((d) => [d.id, d]));
    for (const d of docs.filter((x) => x.state !== 'archived')) {
      const cur = locked.get(d.id);
      // Archived meanwhile by someone else: done already, neither archived nor journaled again.
      if (cur?.state === 'archived') continue;
      // Frozen documents, documents under approval and approved revisions waiting for their effective date stay where they are.
      if (!cur || cur.legalHold || (await activeWorkflow(tx, d.id)) || (await workingRevision(tx, d.id))?.status === 'approved') { skipped++; continue; }
      await tx.update(s.documents).set({ state: 'archived', archivedAt: today, modifiedAt: today }).where(eq(s.documents.id, d.id));
      await refreshHeadline(tx, d.id);
      await audit(tx, ctx.user.id, 'archive', d.id, d.revInForce ?? '');
    }
    return skipped;
  });
  await refresh();
  return { ok: true, message: skipped ? `${skipped} ${ctx.tr('document(s) not archived: legal hold or approval in progress.')}` : undefined };
}

export async function holdDocuments(...args: Parameters<typeof holdDocumentsNow>): Promise<ActionResult> {
  return traceAction('holdDocuments', () => holdDocumentsNow(...args));
}
async function holdDocumentsNow(ids: string[]): Promise<ActionResult> {
  const ctx = await getCtx();
  const busy = throttled(ctx);
  if (busy) return busy;
  if (!ctx.can('archive') || !ctx.screens.retention) return denied(ctx, 'archive');
  const db = await getDb();
  const docs = await visibleDocs(db, ctx, ids);
  await db.transaction(async (tx) => {
    const today = todayIso();
    // Locked and read again: a hold put meanwhile by someone else is not put (nor journaled) twice.
    for (const d of (await lockDocs(tx, docs.map((x) => x.id))).filter((x) => !x.legalHold)) {
      await tx.update(s.documents).set({ legalHold: true, legalHoldAt: today }).where(eq(s.documents.id, d.id));
      await audit(tx, ctx.user.id, 'hold', d.id, d.typeCode);
    }
  });
  await refresh();
  return { ok: true };
}

/**
 * Tells the person who lifted a lock that the author Vigie named could no longer draft and the default one took over,
 * and whether the latter can draft the document (applyPendingDecision). Designated authors stay within the drafting
 * circle (D-14): nobody outside it is told.
 */
async function pendingApplied(ctx: Ctx, d: DocRow, swap: ModifierSwap | null): Promise<ActionResult> {
  // Read again (not the index of the request): the decision just changed who drafts the document.
  if (!swap || !inDraftingCircle(ctx, d, await buildAccessIndex(await getDb(), { users: [ctx.user.id] }))) return { ok: true };
  const who = swap.setAside === swap.modifierId ? ctx.userName(swap.modifierId) : `${ctx.userName(swap.setAside)} → ${ctx.userName(swap.modifierId)}`;
  return { ok: true, message: `${swap.mayDraft ? ctx.tr('Vigie decision applied: the designated author could no longer draft this document; the revision is opened for the default author') : ctx.tr('Vigie decision applied, but neither the designated author nor the default one can draft this document: the revision is opened for the default author, who cannot upload to it')} : ${who}` };
}

/**
 * Lifts a legal hold: the document, its running circuit and an approved revision waiting for its date resume, and an
 * acceptance Vigie sent during the hold applies.
 */
export async function releaseHold(...args: Parameters<typeof releaseHoldNow>): Promise<ActionResult> {
  return traceAction('releaseHold', () => releaseHoldNow(...args));
}
async function releaseHoldNow(docId: string): Promise<ActionResult> {
  const ctx = await getCtx();
  const busy = throttled(ctx);
  if (busy) return busy;
  if (!ctx.can('archive') || !ctx.screens.retention) return denied(ctx, 'archive');
  const db = await getDb();
  const [d] = await visibleDocs(db, ctx, [docId]);
  if (!d) return fail(ctx, msg('Document not found.'));
  const swap = await db.transaction(async (tx) => {
    const cur = await lockDoc(tx, docId);
    if (!cur?.legalHold) return null;
    await tx.update(s.documents).set({ legalHold: false, legalHoldAt: null }).where(eq(s.documents.id, docId));
    // A revision approved during the hold enters into force today at the earliest, never on a date in the past.
    await catchUpEffectiveDates(tx, docId);
    await audit(tx, ctx.user.id, 'release', docId, cur.typeCode);
    return applyPendingDecision(tx, docId);
  });
  await refresh();
  return pendingApplied(ctx, d, swap);
}

/**
 * Restores an archived document to the state it had before: obsolete if Vigie withdrew it, otherwise active. An
 * acceptance Vigie sent while it was archived then applies.
 */
export async function restoreArchived(...args: Parameters<typeof restoreArchivedNow>): Promise<ActionResult> {
  return traceAction('restoreArchived', () => restoreArchivedNow(...args));
}
async function restoreArchivedNow(docId: string): Promise<ActionResult> {
  const ctx = await getCtx();
  const busy = throttled(ctx);
  if (busy) return busy;
  if (!ctx.can('archive') || !ctx.screens.retention) return denied(ctx, 'archive');
  const db = await getDb();
  const [d] = await visibleDocs(db, ctx, [docId]);
  if (!d) return fail(ctx, msg('Document not found.'));
  const swap = await db.transaction(async (tx) => {
    const cur = await lockDoc(tx, docId);
    if (!cur || cur.state !== 'archived' || cur.legalHold) return null;
    // obsoleteAt is only written by an accepted withdrawal (lib/lifecycle.ts) and never cleared.
    const back = cur.obsoleteAt ? 'obsolete' : 'active';
    await tx.update(s.documents).set({ state: back, archivedAt: null, modifiedAt: todayIso() }).where(eq(s.documents.id, docId));
    await catchUpEffectiveDates(tx, docId);
    await refreshHeadline(tx, docId);
    await audit(tx, ctx.user.id, 'restore', docId, `${cur.revInForce ?? ''} → ${back}`.trim());
    return applyPendingDecision(tx, docId);
  });
  await refresh();
  return pendingApplied(ctx, d, swap);
}

// ── Retention of a document (D-20) ───────────────────────────────────────

/** Journal data of a change to a document's retention: what decides who reads its values, as for a metadata edit (D-14). */
const retentionDoc = (d: DocRow) => ({ conf: d.conf, inForce: !!d.revInForce });

/**
 * Date of the event a document's retention counts from, for the triggers Codex cannot know (end of life of the asset,
 * departure of the employee: lib/retention.ts EVENT_TRIGGERS); null clears it. By the owner of an editable record or
 * whoever manages retention (access.ts maySetRetentionEvent), never on a frozen one. A real day, no later than today.
 * Nothing is archived or destroyed when it makes the retention end: the end only shows in Archivage (O-07). Journaled
 * (action 'retention_event'), before → after. `version`: of the record shown (lib/concurrency.ts).
 */
export async function setRetentionEvent(...args: Parameters<typeof setRetentionEventNow>): Promise<ActionResult> {
  return traceAction('setRetentionEvent', () => setRetentionEventNow(...args));
}
async function setRetentionEventNow(docId: string, date: string | null, version: number): Promise<ActionResult> {
  const ctx = await getCtx();
  const busy = throttled(ctx);
  if (busy) return busy;
  const seen = seenVersion(version);
  const db = await getDb();
  const ix = await getAccessIndex(ctx);
  const [d] = await db.select().from(s.documents).where(eq(s.documents.id, String(docId)));
  if (!d) return movedSince(db, ctx, String(docId), (x) => canRead(ctx, x, ix) && maySetRetentionEvent(ctx, x));
  if (!canRead(ctx, d, ix)) return fail(ctx, msg('Document not found.'));
  if (d.legalHold) return fail(ctx, msg('Document under legal hold: it cannot be changed.'));
  if (!maySetRetentionEvent(ctx, d)) {
    const lock = d.ownerId === ctx.user.id ? lockOf(d) : null;
    return lock ? fail(ctx, LOCK_LABEL[lock]) : ctx.can('edit') || ctx.can('archive') ? fail(ctx, msg('Permission required')) : denied(ctx, 'edit');
  }
  if (d.version !== seen) return stale(ctx, seen === null ? null : await lastChangedBy(db, ctx, d.id));
  const parsed = parseEventDate(typeof date === 'string' ? date : null, todayIso());
  if (!parsed.ok) return { ok: false, error: ctx.tr(EVENT_DATE_ISSUE_LABEL[parsed.key]), field: 'eventAt' };
  const res = await db.transaction(async (tx): Promise<{ stale: string | null } | { err: string } | null> => {
    const [cur] = await tx.select().from(s.documents).where(eq(s.documents.id, d.id)).for('update');
    if (cur?.version !== seen) return { stale: cur ? await lastChangedBy(tx, ctx, d.id) : null };
    // A date only means something for a trigger that waits for one; one left from another trigger may still be cleared.
    if (parsed.value && !isEventTrigger(cur.retentionTrigger)) return { err: msg('The retention of this document does not start from an event to enter.') };
    const changed = changes([['retentionEventAt', cur.retentionEventAt, parsed.value]]);
    if (!changed.length) return null;
    await tx.update(s.documents).set({ retentionEventAt: parsed.value, modifiedAt: todayIso() }).where(eq(s.documents.id, d.id));
    await audit(tx, ctx.user.id, 'retention_event', d.id, cur.revInForce ?? cur.revWorking ?? '', null, { changes: changed, doc: retentionDoc(cur) });
    return null;
  });
  if (res && 'stale' in res) return stale(ctx, res.stale);
  if (res) return fail(ctx, res.err);
  await refresh();
  return { ok: true, message: ctx.tr('Changes saved') };
}

/**
 * Retention class of one document (D-20, docs/modele-cible.md §8), by whoever manages retention (access.ts
 * mayManageRetention), on any document they read but a frozen one. `mode` 'type' puts back its type's rule; otherwise
 * the duration, trigger and final disposition sent (lib/registry-rules.ts parseRetentionRule) become a derogation, which
 * a later change of the type's rule leaves as it is (updateType), unless they are the type's rule itself. Journaled
 * (action 'retention'): the class and the derogation, before → after, with the type's rule as detail. Counted per
 * document: its revisions follow it (O-09). Nothing is archived or destroyed here. `version`: of the record shown.
 */
export async function setRetentionClass(...args: Parameters<typeof setRetentionClassNow>): Promise<ActionResult> {
  return traceAction('setRetentionClass', () => setRetentionClassNow(...args));
}
async function setRetentionClassNow(fd: FormData): Promise<ActionResult> {
  const ctx = await getCtx();
  const busy = throttled(ctx);
  if (busy) return busy;
  if (!mayManageRetention(ctx)) return denied(ctx, 'archive');
  const docId = str(fd, 'docId');
  const seen = seenVersion(fd.get('version'));
  const db = await getDb();
  const ix = await getAccessIndex(ctx);
  const [d] = await db.select().from(s.documents).where(eq(s.documents.id, docId));
  if (!d) return movedSince(db, ctx, docId, (x) => canRead(ctx, x, ix));
  if (!canRead(ctx, d, ix)) return fail(ctx, msg('Document not found.'));
  if (d.legalHold) return fail(ctx, msg('Document under legal hold: it cannot be changed.'));
  // A record's retention is its category's (lib/records.ts): Cursus destroys it at its term.
  if (isRecordType(d.typeCode)) return fail(ctx, msg('Personnel file record kept by Cursus: it is not changed in Codex.'));
  if (d.version !== seen) return stale(ctx, seen === null ? null : await lastChangedBy(db, ctx, d.id));
  const toType = str(fd, 'mode') === 'type';
  let rule: Pick<DocRow, 'retentionYears' | 'retentionTrigger' | 'retentionDisposition'> | null = null;
  if (!toType) {
    const p = parseRetentionRule(fd);
    if (!p.ok) return formIssue(ctx, p);
    rule = p.value;
  }
  const res = await db.transaction(async (tx): Promise<{ stale: string | null } | { err: string } | null> => {
    const [cur] = await tx.select().from(s.documents).where(eq(s.documents.id, d.id)).for('update');
    if (cur?.version !== seen) return { stale: cur ? await lastChangedBy(tx, ctx, d.id) : null };
    const [type] = await tx.select().from(s.docTypes).where(eq(s.docTypes.code, cur.typeCode));
    if (!type) return { err: msg('This entry is no longer in the register: reload the page.') };
    const next = rule ?? { retentionYears: type.retentionYears, retentionTrigger: type.retentionTrigger, retentionDisposition: type.retentionDisposition };
    // The type's own rule is no derogation.
    const override = !sameRule(next, type);
    const changed = changes([['retention', retentionValue(cur), retentionValue(next)], ['retentionOverride', cur.retentionOverride, override]]);
    if (!changed.length) return null;
    await tx.update(s.documents).set({ ...next, retentionOverride: override, modifiedAt: todayIso() }).where(eq(s.documents.id, d.id));
    await audit(tx, ctx.user.id, 'retention', d.id, cur.typeCode, null, { changes: [...changed, { field: 'typeRetention', after: retentionValue(type) }], doc: retentionDoc(cur) });
    return null;
  });
  if (res && 'stale' in res) return stale(ctx, res.stale);
  if (res) return fail(ctx, res.err);
  await refresh();
  return { ok: true, message: ctx.tr('Changes saved') };
}

// ── Consultations ────────────────────────────────────────────────────────

/**
 * Journals that the user opened a document's record (action 'consult'), called by the record once shown in the browser,
 * never while it is prefetched. Tied to the revision the record shows (the one in force, else the latest), which decides
 * who reads the entry (lib/access.ts readerMaySeeEntry, D-14), and written once per user and document every
 * CONSULT_WINDOW_MINUTES (lib/lifecycle.ts journalConsultation). A document the user may not read writes nothing.
 * Refreshes nothing: the record stays as shown.
 */
export async function recordConsultation(...args: Parameters<typeof recordConsultationNow>): Promise<ActionResult> {
  return traceAction('recordConsultation', () => recordConsultationNow(...args));
}
async function recordConsultationNow(docId: string): Promise<ActionResult> {
  const ctx = await getCtx();
  const busy = throttled(ctx);
  if (busy) return busy;
  if (typeof docId !== 'string' || !docId) return fail(ctx, msg('Document not found.'));
  const db = await getDb();
  const [[d], ix] = await Promise.all([db.select().from(s.documents).where(eq(s.documents.id, docId)), getAccessIndex(ctx)]);
  if (!d || !canRead(ctx, d, ix)) return fail(ctx, msg('Document not found.'));
  const revs = await db.select({ id: s.revisions.id, letter: s.revisions.letter, status: s.revisions.status }).from(s.revisions).where(eq(s.revisions.docId, docId)).orderBy(asc(s.revisions.id));
  const rev = revs.findLast((r) => r.status === 'in_force') ?? revs.findLast((r) => r.status === 'superseded') ?? revs.at(-1);
  await journalConsultation(db, ctx.user.id, 'consult', docId, rev?.letter ?? '', rev?.id ?? null);
  return { ok: true };
}

// ── Saved searches ───────────────────────────────────────────────────────

const LABEL_MAX = 80;

/**
 * Saves the criteria of /recherche (query, facets, period) and the order of its results under a label: a personal
 * search for whoever may read, a search shared with a department (its members) or the whole group for records managers
 * and administrators (lib/access.ts maySaveSearch). Only criteria are kept: each person who opens it sees the documents
 * they may read.
 */
export async function saveSearch(...args: Parameters<typeof saveSearchNow>): Promise<ActionResult> {
  return traceAction('saveSearch', () => saveSearchNow(...args));
}
async function saveSearchNow(label: string, search: SearchInput, scope: string, department: string | null): Promise<ActionResult> {
  const ctx = await getCtx();
  const busy = throttled(ctx);
  if (busy) return busy;
  if (!(SEARCH_SCOPES as readonly string[]).includes(scope)) return fail(ctx);
  if (!maySaveSearch(ctx, scope)) return ctx.can('read') ? fail(ctx, msg('Permission required')) : denied(ctx, 'read');
  const name = typeof label === 'string' ? label.trim() : '';
  if (!name || name.length > LABEL_MAX) return fail(ctx, msg('Give the search a name (80 characters at most).'));
  // Refused rather than cut down: the search saved is the one shown, or none.
  if (beyondBounds(search)) return fail(ctx, msg('This search goes beyond what a saved search keeps: a text of 200 characters, 50 values per filter, of 300 characters each.'));
  const criteria = cleanCriteria(search);
  if (!hasCriteria(criteria)) return fail(ctx, msg('Pick at least one criterion before saving the search.'));
  const dept = scope === 'department' ? department ?? '' : null;
  // Shared with an existing department, still active: an inactive one takes no new search (lib/org-rules.ts).
  const shared = dept === null ? null : ctx.departments.find((d) => d.code === dept);
  if (shared === undefined) return fail(ctx);
  if (shared && !shared.active) return fail(ctx, msg('This department is inactive: it is no longer offered, except where it is already set.'));
  const db = await getDb();
  const [{ last }] = await db.select({ last: sql<number>`coalesce(max(${s.savedSearches.sort}), -1)` }).from(s.savedSearches);
  await db.insert(s.savedSearches).values({
    label: name, q: criteria.q, facets: criteria.facets, period: criteria.period, orderBy: criteria.sort,
    ownerId: ctx.user.id, scope: scope as SearchScope, department: dept, sort: Number(last) + 1,
  });
  await refresh();
  return { ok: true, message: ctx.tr('Search saved') };
}

/** Deletes a saved search: its owner for a personal one, records managers and administrators for a shared one. */
export async function deleteSavedSearch(...args: Parameters<typeof deleteSavedSearchNow>): Promise<ActionResult> {
  return traceAction('deleteSavedSearch', () => deleteSavedSearchNow(...args));
}
async function deleteSavedSearchNow(id: number): Promise<ActionResult> {
  const ctx = await getCtx();
  const busy = throttled(ctx);
  if (busy) return busy;
  if (!Number.isInteger(id)) return fail(ctx, msg('Saved search not found.'));
  const db = await getDb();
  const [row] = await db.select().from(s.savedSearches).where(eq(s.savedSearches.id, id));
  // Someone else's personal search does not exist for the user.
  if (!row || !seesSavedSearch(ctx, row)) return fail(ctx, msg('Saved search not found.'));
  if (!mayDeleteSearch(ctx, row)) return fail(ctx, msg('Permission required'));
  await db.delete(s.savedSearches).where(eq(s.savedSearches.id, id));
  await refresh();
  return { ok: true, message: ctx.tr('Search deleted') };
}

// ── Administration ───────────────────────────────────────────────────────

function adminOnly(ctx: Ctx): ActionResult | null {
  return ctx.screens.admin ? null : fail(ctx, msg('The simulated role cannot access this screen.'));
}

/**
 * Removes the orphan files that Administration listed (lib/orphans.ts), from the local store and from SharePoint's
 * _staging folder: `keys`, those the dry run showed, of which only the files still orphans go: named by no working
 * version, older than the grace period, each checked again just before; journaled in one entry per store. A records
 * manager with access to Administration only (lib/access.ts mayCleanStorage).
 */
export async function purgeOrphanFiles(...args: Parameters<typeof purgeOrphanFilesNow>): Promise<ActionResult> {
  return traceAction('purgeOrphanFiles', () => purgeOrphanFilesNow(...args));
}
async function purgeOrphanFilesNow(keys: string[]): Promise<ActionResult> {
  const ctx = await getCtx();
  const busy = throttled(ctx);
  if (busy) return busy;
  if (!mayCleanStorage(ctx)) return fail(ctx, msg('The simulated role cannot access this screen.'));
  // Sent back by the page: a list of names, no longer than the one shown.
  if (!Array.isArray(keys) || !keys.length || keys.length > MAX_PER_RUN || !keys.every((k) => typeof k === 'string' && k.length > 0 && k.length <= 512)) return fail(ctx);
  const res = await purgeOrphans(ctx.user.id, { keys });
  if (res === 'busy') return fail(ctx, msg('A storage clean-up is already running.'));
  const { tr, lang } = ctx;
  await refresh();
  return {
    ok: true,
    message: [
      tr('Orphan files removed: {n} ({size}).').replace('{n}', String(res.removed.length)).replace('{size}', fmtSize(res.bytes, lang)),
      res.kept ? tr('Left in place, no longer orphans since the search: {n}.').replace('{n}', String(res.kept)) : '',
      res.failed ? tr('Not removed: {n} (see the server log).').replace('{n}', String(res.failed)) : '',
      res.left - res.failed > 0 ? tr('Orphans left: {n}.').replace('{n}', String(res.left)) : '',
    ].filter(Boolean).join(' '),
  };
}

/**
 * Gives their name {ID}_{version}.{ext} to the files Administration listed as left under their provisional name
 * (lib/provisional.ts): `keys`, those the dry run showed, of which only the ones still to rename go, each looked at again
 * just before. A records manager with access to Administration (mayCleanStorage: the names carry IDs and versions of
 * drafts, D-14). Journaled ('files_renamed').
 */
export async function renameProvisionalFiles(...args: Parameters<typeof renameProvisionalFilesNow>): Promise<ActionResult> {
  return traceAction('renameProvisionalFiles', () => renameProvisionalFilesNow(...args));
}
async function renameProvisionalFilesNow(keys: string[]): Promise<ActionResult> {
  const ctx = await getCtx();
  const busy = throttled(ctx);
  if (busy) return busy;
  if (!mayCleanStorage(ctx)) return fail(ctx, msg('The simulated role cannot access this screen.'));
  if (!Array.isArray(keys) || !keys.length || keys.length > MAX_PER_RUN || !keys.every((k) => typeof k === 'string' && k.length > 0 && k.length <= 512)) return fail(ctx);
  const res = await renameProvisional(ctx.user.id, { keys });
  if (res === 'busy') return fail(ctx, msg('A storage clean-up is already running.'));
  const { tr } = ctx;
  await refresh();
  return {
    ok: true,
    message: [
      tr('Files renamed: {n}.').replace('{n}', String(res.renamed.length)),
      res.kept ? tr('Left, no longer to rename since the search: {n}.').replace('{n}', String(res.kept)) : '',
      res.failed ? tr('Not renamed: {n} (see the server log).').replace('{n}', String(res.failed)) : '',
      res.left - res.failed > 0 ? tr('Still under a provisional name: {n}.').replace('{n}', String(res.left)) : '',
    ].filter(Boolean).join(' '),
  };
}

/**
 * Backs up the database and the files it points to now (lib/backup.ts): an archive in the backup directory, checked once
 * written, journaled, the oldest beyond the rotation removed; refused within 15 minutes of the latest archive
 * (lib/backup.ts ONLINE_MIN_INTERVAL_MS). A records manager with access to Administration only (lib/access.ts
 * mayBackUp). Restoring is not an action: it needs the server stopped (npm run restore).
 */
export async function backUpData(...args: Parameters<typeof backUpDataNow>): Promise<ActionResult> {
  return traceAction('backUpData', () => backUpDataNow(...args));
}
async function backUpDataNow(): Promise<ActionResult> {
  const ctx = await getCtx();
  const busy = throttled(ctx);
  if (busy) return busy;
  if (!mayBackUp(ctx)) return fail(ctx, msg('The simulated role cannot access this screen.'));
  let res: Awaited<ReturnType<typeof backUpNow>>;
  try {
    res = await backUpNow(ctx.user.id);
  } catch (err) {
    log.error('backup failed', { err });
    return fail(ctx, msg('The backup failed: see the server log.'));
  }
  if (res === 'busy') return fail(ctx, msg('A backup is already running.'));
  const { tr, lang } = ctx;
  if ('recent' in res) {
    const at = (iso: string) => fmtDateTime(parisStamp(iso), lang);
    return { ok: false, error: tr('The latest backup was made on {date}, less than 15 minutes ago: it serves as the restore point. The application can back up again from {next}; this wait keeps a run of backups from pushing out the older ones.').replace('{date}', at(res.recent)).replace('{next}', at(res.next)) };
  }
  if ('kind' in res) {
    // A server's database: the files backup (lib/files-backup-core.mjs).
    const s = res.state.files;
    await refresh();
    return {
      ok: true,
      message: [
        tr('Files backed up: {n} ({size}), {copied} of them copied by this backup.').replace('{n}', String(s.count)).replace('{size}', fmtSize(s.bytes, lang)).replace('{copied}', String(s.copied)),
        s.missing.length ? tr('Referenced files missing from storage, not backed up: {n}.').replace('{n}', String(s.missing.length)) : '',
        s.altered.length ? tr('Files whose fingerprint no longer matches, not copied: {n} (run the integrity check).').replace('{n}', String(s.altered.length)) : '',
        s.sharepoint ? tr('Files kept on SharePoint, not included: {n}.').replace('{n}', String(s.sharepoint)) : '',
        res.removed.length ? tr('Older backups removed: {n}.').replace('{n}', String(res.removed.length)) : '',
      ].filter(Boolean).join(' '),
    };
  }
  const f = res.manifest.files;
  await refresh();
  return {
    ok: true,
    message: [
      tr('Backup created: {name} ({size}).').replace('{name}', res.name).replace('{size}', fmtSize(res.size, lang)),
      f.missing.length ? tr('Referenced files missing from storage, not backed up: {n}.').replace('{n}', String(f.missing.length)) : '',
      f.sharepoint ? tr('Files kept on SharePoint, not included: {n}.').replace('{n}', String(f.sharepoint)) : '',
      res.removed.length ? tr('Older backups removed: {n}.').replace('{n}', String(res.removed.length)) : '',
    ].filter(Boolean).join(' '),
  };
}

/**
 * Puts back into the store, from the files backup, the files the database points to and the store lacks
 * (lib/backup.ts restoreFilesNow): after the server's database was restored, or the volume of the files lost. Never
 * replaces nor removes a file. A records manager with access to Administration only (lib/access.ts mayBackUp). With
 * the embedded database, a backup is restored whole, server stopped (npm run restore).
 */
export async function restoreBackedUpFiles(...args: Parameters<typeof restoreBackedUpFilesNow>): Promise<ActionResult> {
  return traceAction('restoreBackedUpFiles', () => restoreBackedUpFilesNow(...args));
}
async function restoreBackedUpFilesNow(): Promise<ActionResult> {
  const ctx = await getCtx();
  const busy = throttled(ctx);
  if (busy) return busy;
  if (!mayBackUp(ctx)) return fail(ctx, msg('The simulated role cannot access this screen.'));
  let res: Awaited<ReturnType<typeof restoreFilesNow>>;
  try {
    res = await restoreFilesNow(ctx.user.id);
  } catch (err) {
    log.error('files restore failed', { err });
    return fail(ctx, msg('Putting the files back failed: see the server log.'));
  }
  if (res === 'busy') return fail(ctx, msg('A backup or a restore is already running.'));
  if (res === 'archive') return fail(ctx, msg('With the embedded database, a backup is restored whole, server stopped (npm run restore).'));
  const { tr, lang } = ctx;
  await refresh();
  const warning = [
    res.notInBackup.length ? tr('Missing from the backup too: {n}.').replace('{n}', String(res.notInBackup.length)) : '',
    res.altered.length ? tr('Altered copies, not put back: {n}.').replace('{n}', String(res.altered.length)) : '',
  ].filter(Boolean).join(' ');
  return {
    ok: true,
    message: tr('Files put back: {n} ({size}); already present: {present}.').replace('{n}', String(res.restored.length)).replace('{size}', fmtSize(res.restoredBytes, lang)).replace('{present}', String(res.present)),
    ...(warning ? { warning } : {}),
  };
}

/**
 * Reads every stored file again and compares it with the SHA-256 recorded when it entered Codex (lib/integrity.ts):
 * altered and missing files are reported and journaled ('integrity_checked'), fingerprints of files stored before they
 * were computed are recorded. Nothing is repaired. A records manager with access to Administration only
 * (lib/access.ts mayCheckIntegrity). Server stopped: npm run integrity.
 */
export async function checkFileIntegrity(...args: Parameters<typeof checkFileIntegrityNow>): Promise<ActionResult> {
  return traceAction('checkFileIntegrity', () => checkFileIntegrityNow(...args));
}
async function checkFileIntegrityNow(): Promise<ActionResult> {
  const ctx = await getCtx();
  const busy = throttled(ctx);
  if (busy) return busy;
  if (!mayCheckIntegrity(ctx)) return fail(ctx, msg('The simulated role cannot access this screen.'));
  let res: Awaited<ReturnType<typeof checkFilesNow>>;
  try {
    res = await checkFilesNow(ctx.user.id);
  } catch (err) {
    log.error('integrity check failed', { err });
    await refresh();
    return fail(ctx, msg('The integrity check failed: see the server log.'));
  }
  if (res === 'busy') return fail(ctx, msg('An integrity check is already running.'));
  const { tr, lang } = ctx;
  await refresh();
  const parts = [
    tr('Files checked: {n} ({size})').replace('{n}', String(res.checked)).replace('{size}', fmtSize(res.bytes, lang)),
    res.alteredCount ? tr('altered: {n}').replace('{n}', String(res.alteredCount)) : '',
    res.missingCount ? tr('missing: {n}').replace('{n}', String(res.missingCount)) : '',
    res.filled ? tr('fingerprints recorded: {n}').replace('{n}', String(res.filled)) : '',
    res.skipped ? tr('not read (SharePoint): {n}').replace('{n}', String(res.skipped)) : '',
  ].filter(Boolean).join(' · ');
  // A discrepancy is a warning, shown longer than a message; the list is on the page and in the journal.
  return res.alteredCount || res.missingCount ? { ok: true, warning: `${parts}. ${tr('List in Administration › Audit log')}` } : { ok: true, message: `${parts}. ${tr('No discrepancy')}` };
}

export async function togglePermission(...args: Parameters<typeof togglePermissionNow>): Promise<ActionResult> {
  return traceAction('togglePermission', () => togglePermissionNow(...args));
}
async function togglePermissionNow(role: string, perm: string): Promise<ActionResult> {
  const ctx = await getCtx();
  const busy = throttled(ctx);
  if (busy) return busy;
  const no = adminOnly(ctx);
  if (no) return no;
  if (!(MATRIX_ROLES as readonly string[]).includes(role) || !(PERMS as readonly string[]).includes(perm)) return fail(ctx);
  // Only cells that change something can be toggled: a row read by a simulated role, a permission Codex checks.
  if (!SIMULATED_MATRIX_ROLES.includes(role) || !ENFORCED_PERMS.includes(perm as Perm)) return fail(ctx, msg('Not enforced in the simulation'));
  // Administration follows the matrix: the row of one's own role keeps its way back in.
  if (perm === 'admin' && role === MATRIX_ROLE[ctx.role]) return fail(ctx, msg('Cannot revoke: your role would lose access to administration.'));
  const db = await getDb();
  await db.transaction(async (tx) => {
    // A missing row is a permission not granted: created as such, then locked, so that two toggles at once give back the
    // first state rather than both turning it the same way.
    await tx.insert(s.rolePermissions).values({ role, perm, granted: false }).onConflictDoNothing();
    const [row] = await tx.select().from(s.rolePermissions).where(and(eq(s.rolePermissions.role, role), eq(s.rolePermissions.perm, perm))).for('update');
    const before = row?.granted ?? false;
    await tx.update(s.rolePermissions).set({ granted: !before }).where(and(eq(s.rolePermissions.role, role), eq(s.rolePermissions.perm, perm)));
    await audit(tx, ctx.user.id, 'perm', { kind: 'permission', id: `${role}:${perm}` }, '', null, { changes: [{ field: 'granted', before, after: !before }] });
  });
  await refresh();
  return { ok: true };
}

// ── Organisation: departments and sites (provisional until the organisation chart, D-19, O-04) ──────────

type OrgRow = { labelFr: string; labelEn: string; active: boolean };

/** A department or a site as the journal stores it: its code or key, labels and state. */
const orgJournal = (kind: OrgKind, id: string, x: OrgRow): [string, AuditValue][] =>
  [[kind === 'department' ? 'code' : 'key', id], ['labelFr', x.labelFr], ['labelEn', x.labelEn], ['active', x.active]];

async function orgRow(tx: Tx, kind: OrgKind, id: string): Promise<OrgRow | undefined> {
  const [row] = kind === 'department'
    ? await tx.select().from(s.departments).where(eq(s.departments.code, id)).for('update')
    : await tx.select().from(s.sites).where(eq(s.sites.key, id)).for('update');
  return row;
}

/** Why this department may not become inactive or be deleted (`next`: its state after, null when deleted), or null. */
async function departmentsIssue(tx: Tx, code: string, next: boolean | null): Promise<string | null> {
  return lastActiveIssue(await tx.select({ code: s.departments.code, active: s.departments.active }).from(s.departments), code, next);
}

/** Department (3-letter code used in IDs) or site. Provisional values until the org chart is provided. */
export async function addOrgValue(...args: Parameters<typeof addOrgValueNow>): Promise<ActionResult> {
  return traceAction('addOrgValue', () => addOrgValueNow(...args));
}
async function addOrgValueNow(kind: 'department' | 'site', code: string, labelFr: string, labelEn: string): Promise<ActionResult> {
  const ctx = await getCtx();
  const busy = throttled(ctx);
  if (busy) return busy;
  const no = adminOnly(ctx);
  if (no) return no;
  if (!isOrgKind(kind)) return fail(ctx);
  const names = orgLabels(labelFr, labelEn);
  if (!names.ok) return formIssue(ctx, names);
  const { labelFr: fr, labelEn: en } = names.value;
  const db = await getDb();
  if (kind === 'department') {
    const key = String(code ?? '').trim().toUpperCase();
    // The context of IDs without attachment: no other code of an ID may read the same (lib/registry-rules.ts).
    const bad = departmentCodeIssue(key, codeSpace(ctx));
    if (bad) return { ok: false, error: ctx.tr(bad), field: 'code' };
    await db.transaction(async (tx) => {
      await tx.insert(s.departments).values({ code: key, labelFr: fr, labelEn: en, sort: await nextSort(tx, s.departments.sort) });
      await audit(tx, ctx.user.id, 'org_add', { kind: 'department', id: key }, '', null, { changes: entryChanges(null, orgJournal(kind, key, { labelFr: fr, labelEn: en, active: true })) });
    });
  } else {
    const key = fr.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 32) || 'site';
    if (ctx.sites.some((x) => x.key === key)) return fail(ctx, msg('Something went wrong'), key);
    await db.transaction(async (tx) => {
      await tx.insert(s.sites).values({ key, labelFr: fr, labelEn: en, sort: await nextSort(tx, s.sites.sort) });
      await audit(tx, ctx.user.id, 'org_add', { kind: 'site', id: key }, '', null, { changes: entryChanges(null, orgJournal(kind, key, { labelFr: fr, labelEn: en, active: true })) });
    });
  }
  await refresh();
  return { ok: true };
}

/**
 * Renames a department or a site (French and English labels), makes it inactive or active again. A department's code
 * never changes: it stands in the IDs of documents without attachment (D-10). An inactive value is no longer offered
 * to a new document or a shared search, and stays wherever it is set (validateFields); an inactive department still
 * takes function holders, for the circuits of its documents (scopeValueOk). One department at least stays active.
 * Journaled before → after.
 */
export async function updateOrgValue(...args: Parameters<typeof updateOrgValueNow>): Promise<ActionResult> {
  return traceAction('updateOrgValue', () => updateOrgValueNow(...args));
}
async function updateOrgValueNow(kind: OrgKind, fd: FormData): Promise<ActionResult> {
  const ctx = await getCtx();
  const busy = throttled(ctx);
  if (busy) return busy;
  const no = adminOnly(ctx);
  if (no) return no;
  if (!isOrgKind(kind) || !(fd instanceof FormData)) return fail(ctx);
  const id = str(fd, 'original');
  const p = parseOrgForm(fd);
  if (!p.ok) return formIssue(ctx, p);
  const next = p.value;
  const db = await getDb();
  const res = await db.transaction(async (tx): Promise<ActionResult> => {
    const cur = await orgRow(tx, kind, id);
    if (!cur) return fail(ctx, msg('This value no longer exists: reload the page.'));
    const last = kind === 'department' && cur.active && !next.active ? await departmentsIssue(tx, id, false) : null;
    if (last) return fail(ctx, last);
    if (kind === 'department') await tx.update(s.departments).set(next).where(eq(s.departments.code, id));
    else await tx.update(s.sites).set(next).where(eq(s.sites.key, id));
    const changed = entryChanges(orgJournal(kind, id, cur), orgJournal(kind, id, next));
    // Saving without a change leaves no entry.
    if (changed.length) await audit(tx, ctx.user.id, 'org_edit', { kind, id }, '', null, { changes: changed });
    return { ok: true, message: ctx.tr('Changes saved') };
  });
  if (res.ok) await refresh();
  return res;
}

/**
 * Deletes a department or a site nothing refers to (lib/queries.ts orgUsage), created by mistake for instance; one in
 * use is made inactive instead. Journaled with the values it had.
 */
export async function deleteOrgValue(...args: Parameters<typeof deleteOrgValueNow>): Promise<ActionResult> {
  return traceAction('deleteOrgValue', () => deleteOrgValueNow(...args));
}
async function deleteOrgValueNow(kind: OrgKind, id: string): Promise<ActionResult> {
  const ctx = await getCtx();
  const busy = throttled(ctx);
  if (busy) return busy;
  const no = adminOnly(ctx);
  if (no) return no;
  if (!isOrgKind(kind) || typeof id !== 'string') return fail(ctx);
  const db = await getDb();
  const res = await db.transaction(async (tx): Promise<ActionResult> => {
    const cur = await orgRow(tx, kind, id);
    if (!cur) return fail(ctx, msg('This value no longer exists: reload the page.'));
    const usage = await orgUsage(tx);
    if (inUse((kind === 'department' ? usage.departments : usage.sites).get(id))) return fail(ctx, kind === 'department' ? msg('This department is in use (documents, people, function holders, shared searches or IDs already given under its code): it cannot be deleted, only made inactive.') : msg('This site is in use (documents or people): it cannot be deleted, only made inactive.'));
    const last = kind === 'department' ? await departmentsIssue(tx, id, null) : null;
    if (last) return fail(ctx, last);
    if (kind === 'department') await tx.delete(s.departments).where(eq(s.departments.code, id));
    else await tx.delete(s.sites).where(eq(s.sites.key, id));
    await audit(tx, ctx.user.id, 'org_remove', { kind, id }, '', null, { changes: entryChanges(orgJournal(kind, id, cur), null) });
    return { ok: true, message: ctx.tr('Deleted.') };
  });
  if (res.ok) await refresh();
  return res;
}

/**
 * Facets a department's page puts forward (/departements/[code]), in order: a list of facets of /recherche (at most
 * MAX_FEATURED, none to put none forward), or null to follow the default ones again (lib/departments.ts). Which facets
 * suit each department awaits the survey of their needs: the default stands until then.
 */
export async function setDepartmentFeatured(...args: Parameters<typeof setDepartmentFeaturedNow>): Promise<ActionResult> {
  return traceAction('setDepartmentFeatured', () => setDepartmentFeaturedNow(...args));
}
async function setDepartmentFeaturedNow(code: string, featured: string[] | null): Promise<ActionResult> {
  const ctx = await getCtx();
  const busy = throttled(ctx);
  if (busy) return busy;
  const no = adminOnly(ctx);
  if (no) return no;
  if (!ctx.departments.some((d) => d.code === code)) return fail(ctx);
  const next = cleanFeatured(featured);
  if (next === undefined) return fail(ctx, msg('Invalid filters: 6 at most, each one once.'));
  // Journal values: the facets, or 'default' for the default ones (an empty list is stored as none, lib/queries.ts).
  const journal = (v: string[] | null): AuditValue => v ?? 'default';
  const db = await getDb();
  await db.transaction(async (tx) => {
    const [cur] = await tx.select().from(s.departments).where(eq(s.departments.code, code)).for('update');
    if (!cur) return;
    await tx.update(s.departments).set({ featured: next }).where(eq(s.departments.code, code));
    const changed = changes([['featured', journal(cur.featured), journal(next)]]);
    // Saving without a change leaves no entry.
    if (changed.length) await audit(tx, ctx.user.id, 'dept_featured', { kind: 'department', id: code }, '', null, { changes: changed });
  });
  await refresh();
  return { ok: true, message: ctx.tr('Changes saved') };
}

/**
 * Whether a holder may be named for this value of a function's scope: a known project; a known department, even
 * inactive (its documents still go through circuits, resolveFunction looks up their department's holders); a programme
 * known and still active (a closed one keeps its holders but takes no new one; its manager answers for it).
 */
async function scopeValueOk(tx: Tx, scope: string, value: string): Promise<boolean> {
  const rows = scope === 'department' ? await tx.select({ code: s.departments.code }).from(s.departments).where(eq(s.departments.code, value))
    : scope === 'project' ? await tx.select({ code: s.projects.code }).from(s.projects).where(eq(s.projects.code, value))
    : scope === 'research' ? await tx.select({ code: s.researchPrograms.code }).from(s.researchPrograms).where(and(eq(s.researchPrograms.code, value), eq(s.researchPrograms.active, true)))
    : [];
  return rows.length > 0;
}

/** Names a holder of a function, for a value of its scope or, with none, for the whole group. */
export async function addFunctionHolder(...args: Parameters<typeof addFunctionHolderNow>): Promise<ActionResult> {
  return traceAction('addFunctionHolder', () => addFunctionHolderNow(...args));
}
async function addFunctionHolderNow(functionKey: string, scopeValue: string | null, userId: string): Promise<ActionResult> {
  const ctx = await getCtx();
  const busy = throttled(ctx);
  if (busy) return busy;
  const no = adminOnly(ctx);
  if (no) return no;
  const fn = ctx.functions.find((f) => f.key === functionKey);
  const u = ctx.users.get(userId);
  if (!fn || !u || u.isSystem) return fail(ctx);
  if (scopeValue != null && typeof scopeValue !== 'string') return fail(ctx);
  const scope = fn.scope === 'global' ? null : scopeValue || null;
  const db = await getDb();
  // A holder decides approval steps: their default role must be able to approve.
  if (!(await approverCheck(db, ctx.users))(u.id)) return fail(ctx, msg('This person cannot approve with their default role.'));
  const res = await db.transaction(async (tx): Promise<ActionResult> => {
    if (scope !== null && !(await scopeValueOk(tx, fn.scope, scope))) return fail(ctx, msg('This department, project or programme does not exist or is no longer active: reload the page.'));
    await tx.insert(s.functionHolders).values({ functionKey, scopeValue: scope, userId });
    await audit(tx, ctx.user.id, 'holder_add', { kind: 'function', id: functionKey }, '', null, { changes: [{ field: 'holder', scope, before: null, after: u.id }] });
    return { ok: true };
  });
  if (res.ok) await refresh();
  return res;
}

export async function removeFunctionHolder(...args: Parameters<typeof removeFunctionHolderNow>): Promise<ActionResult> {
  return traceAction('removeFunctionHolder', () => removeFunctionHolderNow(...args));
}
async function removeFunctionHolderNow(id: number): Promise<ActionResult> {
  const ctx = await getCtx();
  const busy = throttled(ctx);
  if (busy) return busy;
  const no = adminOnly(ctx);
  if (no) return no;
  const db = await getDb();
  await db.transaction(async (tx) => {
    const [h] = await tx.delete(s.functionHolders).where(eq(s.functionHolders.id, id)).returning();
    if (h) await audit(tx, ctx.user.id, 'holder_remove', { kind: 'function', id: h.functionKey }, '', null, { changes: [{ field: 'holder', scope: h.scopeValue, before: h.userId, after: null }] });
  });
  await refresh();
  return { ok: true };
}

// ── Holdings of a person who leaves (point 19 of docs/reste-a-faire.md) ─────────

/**
 * Hands every holding of `from` to the replacement `to` in one operation (lib/transfer.ts): documents and processes
 * owned, open revisions to write, pending approval steps, function holderships, named readers. For a records manager
 * with access to Administration (access.ts mayTransferHoldings). `digest`: that of the simulation the manager confirmed
 * (Administration › Reprise): when the plan reads otherwise now, nothing is written and the page shows it again. The
 * replacement is chosen, never proposed (A15); no account is disabled (O-02).
 */
export async function transferHoldings(...args: Parameters<typeof transferHoldingsNow>): Promise<ActionResult> {
  return traceAction('transferHoldings', () => transferHoldingsNow(...args));
}
async function transferHoldingsNow(fromId: string, toId: string, digest: string): Promise<ActionResult> {
  const ctx = await getCtx();
  const busy = throttled(ctx);
  if (busy) return busy;
  if (!mayTransferHoldings(ctx)) return fail(ctx, msg('The simulated role cannot access this screen.'));
  if (typeof fromId !== 'string' || typeof toId !== 'string' || typeof digest !== 'string') return fail(ctx);
  const from = ctx.users.get(fromId), to = ctx.users.get(toId);
  if (!from || from.isSystem) return fail(ctx, msg('Unknown person.'));
  if (!to || to.isSystem || to.id === from.id) return fail(ctx, msg('Choose a replacement: another person of the group.'));
  const res = await confirmTransfer(await getDb(), ctx.users, ctx.user.id, from.id, to.id, digest);
  if ('changed' in res) return { ok: false, error: ctx.tr('Things changed since the simulation: nothing was transferred. Check the new simulation before confirming.'), stale: true };
  if ('empty' in res) return fail(ctx, msg('Nothing can be transferred to this replacement.'));
  const done = res.done.items.filter((i) => i.ok).length;
  const skipped = res.done.items.filter((i) => i.ok === false).length;
  await refresh();
  return {
    ok: true,
    message: [ctx.tr('{n} item(s) transferred to {to}').replace('{n}', String(done)).replace('{to}', to.name), skipped ? ctx.tr('{n} not transferable, left as they were').replace('{n}', String(skipped)) : ''].filter(Boolean).join(' · '),
  };
}

// ── Controlled vocabularies (point 59 of docs/reste-a-faire.md) ─────────────

/** A term of a vocabulary as the journal stores it: its name and the spellings it also stands for. */
const termJournal = (x: { name: string; aliases: string[] }): [string, AuditValue][] => [['term', x.name], ['aliases', [...x.aliases].sort()]];

/**
 * Gives the documents carrying one of `keys` the value `name` (a term renamed, or merged into another), each journaled
 * as a metadata change ('vocab_apply', before → after, its values as for a metadata edit, D-14). Documents under legal
 * hold keep theirs: the former spelling stays an alias of the term, which still resolves it. Their modification date is
 * left as it is: the document was not edited, the journal says what changed. Returns the documents changed and kept.
 */
async function applyTerm(tx: Tx, ctx: Ctx, kind: VocabKind, keys: ReadonlySet<string>, name: string): Promise<{ changed: number; held: number }> {
  let changed = 0, held = 0;
  for (const d of await documentsWith(tx, kind, keys)) {
    const field = kind === 'source_org' ? 'sourceOrg' : 'keywords';
    const before: string | string[] | null = kind === 'source_org' ? d.sourceOrg : d.keywords;
    const after = kind === 'source_org' ? name : dedupe(d.keywords.map((k) => (keys.has(vocabKey(k)) ? name : k)));
    if (JSON.stringify(before) === JSON.stringify(after)) continue;
    if (d.legalHold) { held++; continue; }
    await tx.update(s.documents).set(kind === 'source_org' ? { sourceOrg: name } : { keywords: after as string[] }).where(eq(s.documents.id, d.id));
    await audit(tx, ctx.user.id, 'vocab_apply', d.id, '', null, { changes: changes([[field, before, after]]), doc: { conf: d.conf, inForce: !!d.revInForce } });
    changed++;
  }
  return { changed, held };
}

function appliedText(ctx: Ctx, x: { changed: number; held: number }): string {
  return [ctx.tr('{n} document(s) updated').replace('{n}', String(x.changed)), x.held ? ctx.tr('{n} document(s) under legal hold unchanged').replace('{n}', String(x.held)) : ''].filter(Boolean).join(' · ');
}

/**
 * Adds a term to a vocabulary from Administration › Vocabulaires: a name no term already stands for (lib/vocab-rules.ts
 * termNameIssue). Who may govern the terms (A05) is not decided: the « Administrer » permission, as for the register.
 */
export async function addVocabTerm(...args: Parameters<typeof addVocabTermNow>): Promise<ActionResult> {
  return traceAction('addVocabTerm', () => addVocabTermNow(...args));
}
async function addVocabTermNow(kind: string, name: string): Promise<ActionResult> {
  const ctx = await getCtx();
  const busy = throttled(ctx);
  if (busy) return busy;
  const no = adminOnly(ctx);
  if (no) return no;
  if (!isVocabKind(kind) || typeof name !== 'string') return fail(ctx);
  const db = await getDb();
  const res = await db.transaction(async (tx): Promise<ActionResult> => {
    // Locked, so that two additions of one spelling cannot both find it free.
    await tx.execute(sql`lock table ${VOCAB_TABLE[kind]} in share row exclusive mode`);
    const issue = termNameIssue(kind, await loadTerms(tx, kind), name);
    if (issue) return { ok: false, error: ctx.tr(TERM_ISSUE_LABEL[issue]), field: 'name' };
    await addTerms(tx, kind, [cleanTerm(name)], ctx.user.id);
    return { ok: true, message: ctx.tr('Term added.') };
  });
  if (res.ok) await refresh();
  return res;
}

/**
 * Renames a term: its documents take the new name (applyTerm), and the former one stays an alias of the term (an
 * import, a document under legal hold still resolve it). The new name must not be another term's.
 */
export async function renameVocabTerm(...args: Parameters<typeof renameVocabTermNow>): Promise<ActionResult> {
  return traceAction('renameVocabTerm', () => renameVocabTermNow(...args));
}
async function renameVocabTermNow(kind: string, id: number, name: string): Promise<ActionResult> {
  const ctx = await getCtx();
  const busy = throttled(ctx);
  if (busy) return busy;
  const no = adminOnly(ctx);
  if (no) return no;
  if (!isVocabKind(kind) || !Number.isInteger(id) || typeof name !== 'string') return fail(ctx);
  const db = await getDb();
  const res = await db.transaction(async (tx): Promise<ActionResult> => {
    await tx.execute(sql`lock table ${VOCAB_TABLE[kind]} in share row exclusive mode`);
    const cur = await termById(tx, kind, id);
    if (!cur) return fail(ctx, msg('Term not found: it may have been merged or renamed.'));
    const issue = termNameIssue(kind, await loadTerms(tx, kind), name, id);
    if (issue) return { ok: false, error: ctx.tr(TERM_ISSUE_LABEL[issue]), field: 'name' };
    const next = cleanTerm(name);
    if (next === cur.name) return { ok: true, message: ctx.tr('Changes saved') };
    const nextKey = vocabKey(next);
    const aliases = dedupe([...cur.aliases, cur.name]).filter((x) => vocabKey(x) !== nextKey);
    const t = VOCAB_TABLE[kind];
    await tx.update(t).set({ name: next, key: nextKey, aliases }).where(eq(t.id, id));
    await audit(tx, ctx.user.id, 'vocab_rename', { kind, id: next }, '', null, { changes: entryChanges(termJournal(cur), termJournal({ name: next, aliases })) });
    const applied = await applyTerm(tx, ctx, kind, new Set(termKeys(cur)), next);
    return { ok: true, message: `${ctx.tr('Changes saved')} · ${appliedText(ctx, applied)}` };
  });
  if (res.ok) await refresh();
  return res;
}

/**
 * Merges a duplicate into the term it duplicates (« SIEMENS SAS » into « Siemens »): the documents of the duplicate
 * take the term's name (applyTerm), the duplicate's spellings become aliases of the term, and the duplicate is removed.
 * Journaled on the term kept, with the spellings it gained.
 */
export async function mergeVocabTerms(...args: Parameters<typeof mergeVocabTermsNow>): Promise<ActionResult> {
  return traceAction('mergeVocabTerms', () => mergeVocabTermsNow(...args));
}
async function mergeVocabTermsNow(kind: string, fromId: number, intoId: number): Promise<ActionResult> {
  const ctx = await getCtx();
  const busy = throttled(ctx);
  if (busy) return busy;
  const no = adminOnly(ctx);
  if (no) return no;
  if (!isVocabKind(kind) || !Number.isInteger(fromId) || !Number.isInteger(intoId)) return fail(ctx);
  if (fromId === intoId) return fail(ctx, msg('Choose another term.'));
  const db = await getDb();
  const res = await db.transaction(async (tx): Promise<ActionResult> => {
    const dup = await termById(tx, kind, fromId);
    const into = await termById(tx, kind, intoId);
    if (!dup || !into) return fail(ctx, msg('Term not found: it may have been merged or renamed.'));
    const t = VOCAB_TABLE[kind];
    const aliases = dedupe([...into.aliases, dup.name, ...dup.aliases]).filter((x) => vocabKey(x) !== into.key);
    await tx.delete(t).where(eq(t.id, dup.id));
    await tx.update(t).set({ aliases }).where(eq(t.id, into.id));
    await audit(tx, ctx.user.id, 'vocab_merge', { kind, id: into.name }, dup.name, null, { changes: entryChanges(termJournal(into), termJournal({ name: into.name, aliases })) });
    const applied = await applyTerm(tx, ctx, kind, new Set(termKeys(dup)), into.name);
    return { ok: true, message: `${ctx.tr('“{from}” merged into “{into}”').replace('{from}', dup.name).replace('{into}', into.name)} · ${appliedText(ctx, applied)}` };
  });
  if (res.ok) await refresh();
  return res;
}

/**
 * Adds to a type's sub-types a value its documents carry outside the list (Administration › Vocabulaires): the list of a
 * type stays open (MET-17, O-05 point 9), and a value entered on a document joins it only when an administrator of the
 * register adopts it. Same label in French and English until the type dialog gives it another; journaled as a change
 * of the type.
 */
export async function adoptSubtype(...args: Parameters<typeof adoptSubtypeNow>): Promise<ActionResult> {
  return traceAction('adoptSubtype', () => adoptSubtypeNow(...args));
}
async function adoptSubtypeNow(typeCode: string, value: string): Promise<ActionResult> {
  const ctx = await getCtx();
  const busy = throttled(ctx);
  if (busy) return busy;
  const no = adminOnly(ctx);
  if (no) return no;
  if (typeof typeCode !== 'string' || typeof value !== 'string') return fail(ctx);
  const label = cleanTerm(value);
  if (!label || label.length > DOC_SUBTYPE_MAX) return fail(ctx);
  // The register's own bounds (lib/registry-rules.ts), so that the type dialog still reads the list.
  if (label.length > SUBTYPE_MAX) return fail(ctx, msg('Label too long for the register. Maximum length'), String(SUBTYPE_MAX));
  const db = await getDb();
  const res = await db.transaction(async (tx): Promise<ActionResult> => {
    const [cur] = await tx.select().from(s.docTypes).where(eq(s.docTypes.code, typeCode)).for('update');
    if (!cur) return fail(ctx, msg('This entry is no longer in the register: reload the page.'));
    if (canonicalSubtype(cur.subtypes, label).listed) return fail(ctx, msg('This sub-type is already in the type’s list.'));
    if (cur.subtypes.length >= SUBTYPES_MAX) return fail(ctx, msg('The type’s list of sub-types is full. Maximum'), String(SUBTYPES_MAX));
    const next = { ...cur, subtypes: [...cur.subtypes, { fr: label, en: label }] };
    await tx.update(s.docTypes).set({ subtypes: next.subtypes }).where(eq(s.docTypes.code, typeCode));
    await audit(tx, ctx.user.id, 'type', { kind: 'type', id: typeCode }, '', null, { changes: entryChanges(typeJournal(cur), typeJournal(next)) });
    return { ok: true, message: ctx.tr('Sub-type “{value}” added to type {type}.').replace('{value}', label).replace('{type}', typeCode) };
  });
  if (res.ok) await refresh();
  return res;
}

// ── Register of types, families, functions; research programmes ──────────

/**
 * Codes an ID may carry (TYPE-CONTEXTE-SEQ), for the collision checks of lib/registry-rules.ts: types, and the
 * departments, projects and programmes that stand as its context.
 */
function codeSpace(ctx: Ctx): CodeSpace {
  return { types: ctx.types.map((x) => x.code), departments: ctx.departments.map((d) => d.code), projects: ctx.projects.map((p) => p.code), programs: ctx.programs.map((p) => p.code) };
}

function formIssue(ctx: Ctx, p: FormIssue): ActionResult {
  return { ok: false, error: ctx.tr(p.key), ...(p.field ? { field: p.field } : {}) };
}

const typeRefs = (ctx: Ctx) => ({ families: ctx.families.map((f) => f.key), functions: ctx.functions.map((f) => f.key) });

/**
 * Next display order of a register or organisation table: after the last one, so never one a value already holds, even
 * after a deletion (the count of values would be).
 */
async function nextSort(tx: Tx, column: typeof s.docTypes.sort | typeof s.families.sort | typeof s.functions.sort | typeof s.departments.sort | typeof s.sites.sort) {
  const [{ last }] = await tx.select({ last: sql<number>`coalesce(max(${column}), -1)::int` }).from(column.table);
  return Number(last) + 1;
}

/**
 * The refusal of a type setting that its documents would no longer meet (origin, attachment or confidentiality left
 * out): how many, and which ones to records managers only, since the list names drafts (D-14).
 */
function outsideTypeText(ctx: Ctx, ids: string[]): string {
  const shown = ctx.seesAll ? ` ${ids.slice(0, 10).join(', ')}${ids.length > 10 ? ` (+${ids.length - 10})` : ''}` : '';
  return `${ctx.tr('{n} document(s) of this type would no longer be allowed by this setting (origin, attachment or confidentiality). They keep their classification, but their next metadata edit will ask to reclassify them.').replace('{n}', String(ids.length))}${shown}`;
}

/** Key of the tokens below, drawn at start: a token tells nothing of the documents it stands for (D-14). */
const OUTSIDE_KEY = randomBytes(32);

/**
 * What confirms leaving documents out of their type: the type, the setting asked about and the documents it left out,
 * sealed. Any other setting, or another document left out since, makes another token, and the question is asked again.
 */
function outsideToken(code: string, next: Pick<TypeValues, 'origins' | 'attachments' | 'confAllowed'>, ids: string[]): string {
  return createHmac('sha256', OUTSIDE_KEY).update(JSON.stringify([code, next.origins, next.attachments, next.confAllowed, [...ids].sort()])).digest('base64url');
}

/**
 * Adds a type to the register (Administration › Registre des types): every setting of lib/registry-rules.ts
 * parseTypeForm, a code no other type, department, project, programme or QMS has. Journaled with its values.
 */
export async function createType(...args: Parameters<typeof createTypeNow>): Promise<ActionResult> {
  return traceAction('createType', () => createTypeNow(...args));
}
async function createTypeNow(fd: FormData): Promise<ActionResult> {
  const ctx = await getCtx();
  const busy = throttled(ctx);
  if (busy) return busy;
  const no = adminOnly(ctx);
  if (no) return no;
  const p = parseTypeForm(fd, typeRefs(ctx));
  if (!p.ok) return formIssue(ctx, p);
  const next = p.value;
  const bad = typeCodeIssue(next.code, codeSpace(ctx));
  if (bad) return { ok: false, error: ctx.tr(bad), field: 'code' };
  const fixed = builtInTypeIssue(next.code, next);
  if (fixed) return fail(ctx, fixed);
  const db = await getDb();
  await db.transaction(async (tx) => {
    await tx.insert(s.docTypes).values({ ...next, source: 'codex', sort: await nextSort(tx, s.docTypes.sort) });
    await audit(tx, ctx.user.id, 'type_add', { kind: 'type', id: next.code }, '', null, { changes: entryChanges(null, typeJournal(next)) });
  });
  await refresh();
  return { ok: true, message: ctx.tr('Added.') };
}

/**
 * Every setting of a type. A type in use (documents, pieces a project expects: lib/queries.ts registryUsage) keeps its
 * code; its documents follow a change of family. A setting that leaves out an origin, attachment or confidentiality some
 * of its documents have is refused with their number until confirmed: `confirmOut` must carry the token of that refusal
 * (outsideToken), so a confirmation covers the documents it was shown and no other. They keep their values, and their
 * next metadata edit asks to reclassify them (validateFields).
 */
export async function updateType(...args: Parameters<typeof updateTypeNow>): Promise<ActionResult> {
  return traceAction('updateType', () => updateTypeNow(...args));
}
async function updateTypeNow(fd: FormData): Promise<ActionResult> {
  const ctx = await getCtx();
  const busy = throttled(ctx);
  if (busy) return busy;
  const no = adminOnly(ctx);
  if (no) return no;
  const original = str(fd, 'original');
  if (!ctx.typeByCode.has(original)) return fail(ctx, msg('This entry is no longer in the register: reload the page.'));
  const p = parseTypeForm(fd, typeRefs(ctx));
  if (!p.ok) return formIssue(ctx, p);
  const next = p.value;
  const bad = typeCodeIssue(next.code, codeSpace(ctx), original);
  if (bad) return { ok: false, error: ctx.tr(bad), field: 'code' };
  // The type of templates stays without attachment, under its code as under the one it would take.
  const fixed = builtInTypeIssue(original, next) ?? builtInTypeIssue(next.code, next);
  if (fixed) return fail(ctx, fixed);
  const db = await getDb();
  const res = await db.transaction(async (tx): Promise<ActionResult> => {
    const [cur] = await tx.select().from(s.docTypes).where(eq(s.docTypes.code, original)).for('update');
    if (!cur) return fail(ctx, msg('This entry is no longer in the register: reload the page.'));
    if (next.code !== original && (await registryUsage(tx)).types.has(original)) return { ok: false, error: ctx.tr('This type is used (documents, a piece expected on a project, target type of a template, or the type of templates): its code no longer changes and it cannot be deleted, only made inactive.'), field: 'code' };
    const narrower = cur.origins.some((o) => !next.origins.includes(o)) || cur.attachments.some((a) => !next.attachments.includes(a)) || cur.confAllowed.some((c) => !next.confAllowed.includes(c));
    if (narrower) {
      const docs = await tx.select({ id: s.documents.id, origin: s.documents.origin, attachment: s.documents.attachment, conf: s.documents.conf })
        .from(s.documents).where(eq(s.documents.typeCode, original)).orderBy(asc(s.documents.id));
      const out = docs.filter((d) => outsideType(d, next) && !outsideType(d, cur)).map((d) => d.id);
      const token = out.length ? outsideToken(original, next, out) : null;
      if (token && fd.get('confirmOut') !== token) return { ok: false, error: outsideTypeText(ctx, out), field: 'confirmOut', confirm: token };
    }
    await tx.update(s.docTypes).set(next).where(eq(s.docTypes.code, original));
    // A document's family is its type's (lists, facets, classification plan).
    if (next.family !== cur.family) await tx.update(s.documents).set({ family: next.family }).where(eq(s.documents.typeCode, next.code));
    const changed = entryChanges(typeJournal(cur), typeJournal(next));
    // Saving without a change leaves no entry.
    if (changed.length) await audit(tx, ctx.user.id, 'type', { kind: 'type', id: next.code }, '', null, { changes: changed });
    if (fd.get('applyRetention') !== 'on') return { ok: true, message: ctx.tr('Changes saved') };
    const applied = await applyTypeRetention(tx, ctx, next);
    return { ok: true, message: `${ctx.tr('Changes saved')} · ${retentionAppliedText(ctx, applied)}` };
  });
  if (res.ok) await refresh();
  return res;
}

/**
 * Applies the retention rule of a type to its documents that follow it (retention_override false) and differ from it,
 * each journaled (action 'retention_type', before → after, as a metadata edit, D-14), then the whole in one entry on the
 * type. Derogations are left as they are, and so are frozen documents (they keep their class until a records manager
 * puts the type's rule back on them, setRetentionClass). Nothing is archived or destroyed (O-07).
 */
async function applyTypeRetention(tx: Tx, ctx: Ctx, type: Pick<TypeValues, 'code' | 'retentionYears' | 'retentionTrigger' | 'retentionDisposition'>) {
  // Locked in the order of their IDs, then read (READ COMMITTED; revue du lot 9): a hold or a derogation committed
  // meanwhile is waited for and seen, never overwritten by the type's rule.
  const docs = await tx.select().from(s.documents).where(eq(s.documents.typeCode, type.code)).orderBy(asc(s.documents.id)).for('update');
  const rule = { retentionYears: type.retentionYears, retentionTrigger: type.retentionTrigger, retentionDisposition: type.retentionDisposition };
  const following = docs.filter((d) => !d.retentionOverride && !sameRule(d, rule));
  const held = following.filter((d) => d.legalHold).length;
  const today = todayIso();
  let applied = 0;
  for (const d of following.filter((x) => !x.legalHold)) {
    await tx.update(s.documents).set({ ...rule, modifiedAt: today }).where(eq(s.documents.id, d.id));
    await audit(tx, ctx.user.id, 'retention_type', d.id, type.code, null, { changes: changes([['retention', retentionValue(d), retentionValue(rule)]]), doc: retentionDoc(d) });
    applied++;
  }
  const overrides = docs.filter((d) => d.retentionOverride).length;
  if (applied) await audit(tx, ctx.user.id, 'retention_applied', { kind: 'type', id: type.code }, '', null, { changes: [{ field: 'retention', after: retentionValue(rule) }, { field: 'retentionDocs', after: String(applied) }] });
  return { applied, overrides, held };
}

function retentionAppliedText(ctx: Ctx, x: { applied: number; overrides: number; held: number }): string {
  return [
    ctx.tr('rule applied to {n} document(s)').replace('{n}', String(x.applied)),
    x.overrides ? ctx.tr('{n} derogation(s) unchanged').replace('{n}', String(x.overrides)) : '',
    x.held ? ctx.tr('{n} document(s) under legal hold unchanged').replace('{n}', String(x.held)) : '',
  ].filter(Boolean).join(' · ');
}

/** Deletes a type nothing uses (lib/queries.ts registryUsage); one in use can only be made inactive. Journaled with its values. */
export async function deleteType(...args: Parameters<typeof deleteTypeNow>): Promise<ActionResult> {
  return traceAction('deleteType', () => deleteTypeNow(...args));
}
async function deleteTypeNow(code: string): Promise<ActionResult> {
  const ctx = await getCtx();
  const busy = throttled(ctx);
  if (busy) return busy;
  const no = adminOnly(ctx);
  if (no) return no;
  const db = await getDb();
  const res = await db.transaction(async (tx): Promise<ActionResult> => {
    const [cur] = await tx.select().from(s.docTypes).where(eq(s.docTypes.code, String(code))).for('update');
    if (!cur) return fail(ctx, msg('This entry is no longer in the register: reload the page.'));
    if ((await registryUsage(tx)).types.has(cur.code)) return fail(ctx, msg('This type is used (documents, a piece expected on a project, target type of a template, or the type of templates): its code no longer changes and it cannot be deleted, only made inactive.'));
    await tx.delete(s.docTypes).where(eq(s.docTypes.code, cur.code));
    await audit(tx, ctx.user.id, 'type_remove', { kind: 'type', id: cur.code }, '', null, { changes: entryChanges(typeJournal(cur), null) });
    return { ok: true, message: ctx.tr('Deleted.') };
  });
  if (res.ok) await refresh();
  return res;
}

/** Adds a family of types: key, labels, deck group (D-08). */
export async function createFamily(...args: Parameters<typeof createFamilyNow>): Promise<ActionResult> {
  return traceAction('createFamily', () => createFamilyNow(...args));
}
async function createFamilyNow(fd: FormData): Promise<ActionResult> {
  const ctx = await getCtx();
  const busy = throttled(ctx);
  if (busy) return busy;
  const no = adminOnly(ctx);
  if (no) return no;
  const p = parseFamilyForm(fd);
  if (!p.ok) return formIssue(ctx, p);
  const bad = keyIssue(p.value.key, ctx.families.map((f) => f.key));
  if (bad) return { ok: false, error: ctx.tr(bad), field: 'key' };
  const db = await getDb();
  await db.transaction(async (tx) => {
    await tx.insert(s.families).values({ ...p.value, sort: await nextSort(tx, s.families.sort) });
    await audit(tx, ctx.user.id, 'family_add', { kind: 'family', id: p.value.key }, '', null, { changes: entryChanges(null, familyJournal(p.value)) });
  });
  await refresh();
  return { ok: true, message: ctx.tr('Added.') };
}

/** Labels and deck group of a family; its key only while no type or document has it. */
export async function updateFamily(...args: Parameters<typeof updateFamilyNow>): Promise<ActionResult> {
  return traceAction('updateFamily', () => updateFamilyNow(...args));
}
async function updateFamilyNow(fd: FormData): Promise<ActionResult> {
  const ctx = await getCtx();
  const busy = throttled(ctx);
  if (busy) return busy;
  const no = adminOnly(ctx);
  if (no) return no;
  const original = str(fd, 'original');
  const p = parseFamilyForm(fd);
  if (!p.ok) return formIssue(ctx, p);
  const next = p.value;
  const bad = keyIssue(next.key, ctx.families.map((f) => f.key), original);
  if (bad) return { ok: false, error: ctx.tr(bad), field: 'key' };
  const db = await getDb();
  const res = await db.transaction(async (tx): Promise<ActionResult> => {
    const [cur] = await tx.select().from(s.families).where(eq(s.families.key, original)).for('update');
    if (!cur) return fail(ctx, msg('This entry is no longer in the register: reload the page.'));
    if (next.key !== original && (await registryUsage(tx)).families.has(original)) return { ok: false, error: ctx.tr('This family holds types or documents: its key no longer changes and it cannot be deleted.'), field: 'key' };
    await tx.update(s.families).set(next).where(eq(s.families.key, original));
    const changed = entryChanges(familyJournal(cur), familyJournal(next));
    if (changed.length) await audit(tx, ctx.user.id, 'family', { kind: 'family', id: next.key }, '', null, { changes: changed });
    return { ok: true, message: ctx.tr('Changes saved') };
  });
  if (res.ok) await refresh();
  return res;
}

/** Deletes a family without types or documents. */
export async function deleteFamily(...args: Parameters<typeof deleteFamilyNow>): Promise<ActionResult> {
  return traceAction('deleteFamily', () => deleteFamilyNow(...args));
}
async function deleteFamilyNow(key: string): Promise<ActionResult> {
  const ctx = await getCtx();
  const busy = throttled(ctx);
  if (busy) return busy;
  const no = adminOnly(ctx);
  if (no) return no;
  const db = await getDb();
  const res = await db.transaction(async (tx): Promise<ActionResult> => {
    const [cur] = await tx.select().from(s.families).where(eq(s.families.key, String(key))).for('update');
    if (!cur) return fail(ctx, msg('This entry is no longer in the register: reload the page.'));
    if ((await registryUsage(tx)).families.has(cur.key)) return fail(ctx, msg('This family holds types or documents: its key no longer changes and it cannot be deleted.'));
    await tx.delete(s.families).where(eq(s.families.key, cur.key));
    await audit(tx, ctx.user.id, 'family_remove', { kind: 'family', id: cur.key }, '', null, { changes: entryChanges(familyJournal(cur), null) });
    return { ok: true, message: ctx.tr('Deleted.') };
  });
  if (res.ok) await refresh();
  return res;
}

/** Adds a function that circuits may be made of: key, labels, scope its holders are looked up in. */
export async function createFunction(...args: Parameters<typeof createFunctionNow>): Promise<ActionResult> {
  return traceAction('createFunction', () => createFunctionNow(...args));
}
async function createFunctionNow(fd: FormData): Promise<ActionResult> {
  const ctx = await getCtx();
  const busy = throttled(ctx);
  if (busy) return busy;
  const no = adminOnly(ctx);
  if (no) return no;
  const p = parseFunctionForm(fd);
  if (!p.ok) return formIssue(ctx, p);
  const bad = keyIssue(p.value.key, ctx.functions.map((f) => f.key));
  if (bad) return { ok: false, error: ctx.tr(bad), field: 'key' };
  const fixed = builtInScopeIssue(p.value.key, p.value.scope);
  if (fixed) return { ok: false, error: ctx.tr(fixed), field: 'scope' };
  const db = await getDb();
  await db.transaction(async (tx) => {
    await tx.insert(s.functions).values({ ...p.value, sort: await nextSort(tx, s.functions.sort) });
    await audit(tx, ctx.user.id, 'function_add', { kind: 'function', id: p.value.key }, '', null, { changes: entryChanges(null, functionJournal(p.value)) });
  });
  await refresh();
  return { ok: true, message: ctx.tr('Added.') };
}

/**
 * Labels of a function; its key only while no circuit, holder or started circuit refers to it; its scope only while it
 * has no holder (each is named for a value of the scope), and never for a function the rules of Codex name
 * (lib/registry-rules.ts BUILT_IN_SCOPES). Circuits already started keep the labels they were started with.
 */
export async function updateFunction(...args: Parameters<typeof updateFunctionNow>): Promise<ActionResult> {
  return traceAction('updateFunction', () => updateFunctionNow(...args));
}
async function updateFunctionNow(fd: FormData): Promise<ActionResult> {
  const ctx = await getCtx();
  const busy = throttled(ctx);
  if (busy) return busy;
  const no = adminOnly(ctx);
  if (no) return no;
  const original = str(fd, 'original');
  const p = parseFunctionForm(fd);
  if (!p.ok) return formIssue(ctx, p);
  const next = p.value;
  const bad = keyIssue(next.key, ctx.functions.map((f) => f.key), original);
  if (bad) return { ok: false, error: ctx.tr(bad), field: 'key' };
  // A function the rules of Codex name keeps its scope, under its key as under the one it would take.
  const fixed = builtInScopeIssue(original, next.scope) ?? builtInScopeIssue(next.key, next.scope);
  if (fixed) return { ok: false, error: ctx.tr(fixed), field: 'scope' };
  const db = await getDb();
  const res = await db.transaction(async (tx): Promise<ActionResult> => {
    const [cur] = await tx.select().from(s.functions).where(eq(s.functions.key, original)).for('update');
    if (!cur) return fail(ctx, msg('This entry is no longer in the register: reload the page.'));
    if (next.key !== original && (await registryUsage(tx)).functions.has(original)) return { ok: false, error: ctx.tr('This function is in a circuit, has holders, served in a circuit started or is named by the rules of Codex (project manager, client approval, head of department): its key no longer changes and it cannot be deleted.'), field: 'key' };
    if (next.scope !== cur.scope) {
      const [held] = await tx.select({ id: s.functionHolders.id }).from(s.functionHolders).where(eq(s.functionHolders.functionKey, original)).limit(1);
      if (held) return { ok: false, error: ctx.tr('The scope of a function that has holders does not change: remove its holders first.'), field: 'scope' };
    }
    await tx.update(s.functions).set(next).where(eq(s.functions.key, original));
    const changed = entryChanges(functionJournal(cur), functionJournal(next));
    if (changed.length) await audit(tx, ctx.user.id, 'function', { kind: 'function', id: next.key }, '', null, { changes: changed });
    return { ok: true, message: ctx.tr('Changes saved') };
  });
  if (res.ok) await refresh();
  return res;
}

/** Deletes a function no circuit, holder or started circuit refers to. */
export async function deleteFunction(...args: Parameters<typeof deleteFunctionNow>): Promise<ActionResult> {
  return traceAction('deleteFunction', () => deleteFunctionNow(...args));
}
async function deleteFunctionNow(key: string): Promise<ActionResult> {
  const ctx = await getCtx();
  const busy = throttled(ctx);
  if (busy) return busy;
  const no = adminOnly(ctx);
  if (no) return no;
  const db = await getDb();
  const res = await db.transaction(async (tx): Promise<ActionResult> => {
    const [cur] = await tx.select().from(s.functions).where(eq(s.functions.key, String(key))).for('update');
    if (!cur) return fail(ctx, msg('This entry is no longer in the register: reload the page.'));
    if ((await registryUsage(tx)).functions.has(cur.key)) return fail(ctx, msg('This function is in a circuit, has holders, served in a circuit started or is named by the rules of Codex (project manager, client approval, head of department): its key no longer changes and it cannot be deleted.'));
    await tx.delete(s.functions).where(eq(s.functions.key, cur.key));
    await audit(tx, ctx.user.id, 'function_remove', { kind: 'function', id: cur.key }, '', null, { changes: entryChanges(functionJournal(cur), null) });
    return { ok: true, message: ctx.tr('Deleted.') };
  });
  if (res.ok) await refresh();
  return res;
}

const programJournal = (x: ProgramValues | typeof s.researchPrograms.$inferSelect): [string, AuditValue][] => [['code', x.code], ['name', x.name], ['managerId', x.managerId], ['active', x.active]];

/** The manager of a programme: a person of the group, never a system actor. */
const programManagerOk = (ctx: Ctx, id: string) => !!ctx.users.get(id) && !ctx.users.get(id)!.isSystem;

/**
 * Adds a research programme (D-08, D-10): its code is the context of its documents' IDs, so no type, department,
 * project, other programme or QMS may have it.
 */
export async function createProgram(...args: Parameters<typeof createProgramNow>): Promise<ActionResult> {
  return traceAction('createProgram', () => createProgramNow(...args));
}
async function createProgramNow(fd: FormData): Promise<ActionResult> {
  const ctx = await getCtx();
  const busy = throttled(ctx);
  if (busy) return busy;
  const no = adminOnly(ctx);
  if (no) return no;
  const p = parseProgramForm(fd);
  if (!p.ok) return formIssue(ctx, p);
  const next = p.value;
  const bad = programCodeIssue(next.code, codeSpace(ctx));
  if (bad) return { ok: false, error: ctx.tr(bad), field: 'code' };
  if (!programManagerOk(ctx, next.managerId)) return { ok: false, error: ctx.tr('Choose the programme manager.'), field: 'managerId' };
  const db = await getDb();
  await db.transaction(async (tx) => {
    await tx.insert(s.researchPrograms).values(next);
    await audit(tx, ctx.user.id, 'program_add', { kind: 'program', id: next.code }, '', null, { changes: entryChanges(null, programJournal(next)) });
  });
  await refresh();
  return { ok: true, message: ctx.tr('Added.') };
}

/**
 * Name, manager and state of a programme; its code only while no document or holder has it. An inactive programme is no
 * longer offered to a new document; those that have it keep it.
 */
export async function updateProgram(...args: Parameters<typeof updateProgramNow>): Promise<ActionResult> {
  return traceAction('updateProgram', () => updateProgramNow(...args));
}
async function updateProgramNow(fd: FormData): Promise<ActionResult> {
  const ctx = await getCtx();
  const busy = throttled(ctx);
  if (busy) return busy;
  const no = adminOnly(ctx);
  if (no) return no;
  const original = str(fd, 'original');
  const p = parseProgramForm(fd);
  if (!p.ok) return formIssue(ctx, p);
  const next = p.value;
  const bad = programCodeIssue(next.code, codeSpace(ctx), original);
  if (bad) return { ok: false, error: ctx.tr(bad), field: 'code' };
  if (!programManagerOk(ctx, next.managerId)) return { ok: false, error: ctx.tr('Choose the programme manager.'), field: 'managerId' };
  const db = await getDb();
  const res = await db.transaction(async (tx): Promise<ActionResult> => {
    const [cur] = await tx.select().from(s.researchPrograms).where(eq(s.researchPrograms.code, original)).for('update');
    if (!cur) return fail(ctx, msg('This entry is no longer in the register: reload the page.'));
    if (next.code !== original && (await registryUsage(tx)).programs.has(original)) return { ok: false, error: ctx.tr('This programme has documents or function holders: its code no longer changes and it cannot be deleted, only made inactive.'), field: 'code' };
    await tx.update(s.researchPrograms).set(next).where(eq(s.researchPrograms.code, original));
    const changed = entryChanges(programJournal(cur), programJournal(next));
    if (changed.length) await audit(tx, ctx.user.id, 'program', { kind: 'program', id: next.code }, '', null, { changes: changed });
    return { ok: true, message: ctx.tr('Changes saved') };
  });
  if (res.ok) await refresh();
  return res;
}

/** Deletes a programme no document or holder has; a closed one in use is made inactive instead. */
export async function deleteProgram(...args: Parameters<typeof deleteProgramNow>): Promise<ActionResult> {
  return traceAction('deleteProgram', () => deleteProgramNow(...args));
}
async function deleteProgramNow(code: string): Promise<ActionResult> {
  const ctx = await getCtx();
  const busy = throttled(ctx);
  if (busy) return busy;
  const no = adminOnly(ctx);
  if (no) return no;
  const db = await getDb();
  const res = await db.transaction(async (tx): Promise<ActionResult> => {
    const [cur] = await tx.select().from(s.researchPrograms).where(eq(s.researchPrograms.code, String(code))).for('update');
    if (!cur) return fail(ctx, msg('This entry is no longer in the register: reload the page.'));
    if ((await registryUsage(tx)).programs.has(cur.code)) return fail(ctx, msg('This programme has documents or function holders: its code no longer changes and it cannot be deleted, only made inactive.'));
    await tx.delete(s.researchPrograms).where(eq(s.researchPrograms.code, cur.code));
    await audit(tx, ctx.user.id, 'program_remove', { kind: 'program', id: cur.code }, '', null, { changes: entryChanges(programJournal(cur), null) });
    return { ok: true, message: ctx.tr('Deleted.') };
  });
  if (res.ok) await refresh();
  return res;
}
