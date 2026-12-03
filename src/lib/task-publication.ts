// What Codex publishes to the suite of « À traiter » (Norma 2.4, contract norma/contrats/taches-v1.md): pure rules, no
// database. Each item of myActions (lib/queries.ts, the routing rules of the home, the badge and the bell) becomes one row
// of the projection published_tasks for its person (lib/published-tasks.ts); no rule of its own decides who gets what.
import type { Conf, TaskAction, TaskNature, TaskResult, TaskState } from '@/db/schema';
import type { ActionKind, MyAction } from './queries';
import { RECORD_TYPE } from './records';

/** Each kind of item of « À traiter »: nature, labels (French, English) and the actions Codex opens on it. */
export const TASK_TYPES: Readonly<Record<ActionKind, { nature: TaskNature; fr: string; en: string; actions: readonly TaskAction[] }>> = {
  step: { nature: 'approbation', fr: 'Étape de circuit de validation', en: 'Approval step', actions: ['ouvrir', 'approuver', 'refuser', 'commenter'] },
  rejected: { nature: 'tache', fr: 'Révision renvoyée en rédaction', en: 'Revision sent back to drafting', actions: ['ouvrir'] },
  recalled: { nature: 'tache', fr: 'Demande de validation rappelée', en: 'Approval request recalled', actions: ['ouvrir'] },
  eco: { nature: 'tache', fr: 'Révision à rédiger (ECO)', en: 'Revision to draft (ECO)', actions: ['ouvrir'] },
  graft: { nature: 'tache', fr: 'Modification acceptée à reporter', en: 'Accepted change to graft', actions: ['ouvrir'] },
  draft: { nature: 'tache', fr: 'Révision jamais soumise à validation', en: 'Revision never sent for approval', actions: ['ouvrir'] },
  review: { nature: 'tache', fr: 'Revue périodique du document', en: 'Periodic review of the document', actions: ['ouvrir'] },
  renew: { nature: 'tache', fr: 'Document arrivant à expiration', en: 'Document expiring', actions: ['ouvrir'] },
};

/** Longest title published (the column's limit). */
export const TITLE_MAX = 300;

/** What the projection knows of an item's document. */
export type TaskDoc = { id: string; title: string; conf: Conf; typeCode: string; projectCode: string | null; projectConfidential: boolean };

/**
 * A task whose document must not be named outside Codex (contract § 3, TA-9): a document confidential or very
 * confidential, a personnel file (DPE), a document of a project confidential in Keystone. Elsewhere it shows under its
 * type only; its title is the document's ID, never its title.
 */
export function isSensitive(d: TaskDoc): boolean {
  return d.conf === 'confidentiel' || d.conf === 'tres_confidentiel' || d.typeCode === RECORD_TYPE || d.projectConfidential;
}

/** The neutral title: « <ID> — <title> », or the ID alone for a sensitive document. */
export function taskTitle(d: TaskDoc): string {
  if (isSensitive(d)) return d.id;
  const t = `${d.id} — ${d.title.replace(/\s+/g, ' ').trim()}`;
  return t.length > TITLE_MAX ? `${t.slice(0, TITLE_MAX - 1)}…` : t;
}

/**
 * The stable identifier of an item: its key in « À traiter » (`<kind>:<document or circuit>`), the step's index added for
 * an approval (each step of a circuit is its own approval: `step:W-12-1`).
 */
export function taskIdOf(a: Pick<MyAction, 'kind' | 'key'>, step: number | null): string {
  return a.kind === 'step' && step != null ? `${a.key}-${step}` : a.key;
}

/** The row's version: what the item says now (a later step, a new date, another revision change it). */
export function taskVersion(a: Pick<MyAction, 'detail' | 'due' | 'href'>): string {
  let h = 0x811c9dc5;
  for (const ch of `${a.detail}\u0000${a.due ?? ''}\u0000${a.href}`) h = Math.imul(h ^ ch.codePointAt(0)!, 0x01000193) >>> 0;
  return h.toString(16).padStart(8, '0');
}

/** The absolute deep link of an item: Codex's public address, else the local one (development). */
export function taskLink(base: string, href: string): string {
  return `${base.replace(/\/+$/, '')}${href.startsWith('/') ? href : `/${href}`}`;
}

/** Codex's public address for the links (CODEX_PUBLIC_URL, https or a local http address), else the local default. */
export function publicBase(raw: string | undefined): string {
  try {
    const u = new URL((raw ?? '').trim());
    if (u.protocol === 'https:' || (u.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(u.hostname))) return u.origin;
  } catch { /* unset or invalid: the local default */ }
  return 'http://localhost:3100';
}

/** Days a closed item stays published (contract § 1: « décidé cette semaine »), then goes. */
export const CLOSED_KEPT_DAYS = 30;

/**
 * How an item that left « À traiter » ended. An approval step: approved when the circuit went past it with its date
 * (decideStep), rejected when the circuit stopped there rejected by the person, cancelled otherwise (recalled, closed by
 * a withdrawal, reassigned or delegated to someone else). Any other task: done (sent for approval, review recorded…).
 */
export function closingOf(
  nature: TaskNature,
  step: { idx: number; assigneeId: string; date: string | null } | null,
  wf: { step: number; outcome: string | null; closedBy: string | null } | null,
  userId: string,
): { state: TaskState; result: TaskResult | null } {
  if (nature !== 'approbation') return { state: 'faite', result: null };
  if (!step || !wf || step.assigneeId !== userId) return { state: 'annulee', result: null };
  if (wf.outcome === 'rejected' && wf.step === step.idx && wf.closedBy === userId) return { state: 'faite', result: 'refusee' };
  if (step.date && (wf.step > step.idx || wf.outcome === 'approved')) return { state: 'faite', result: 'approuvee' };
  return { state: 'annulee', result: null };
}
