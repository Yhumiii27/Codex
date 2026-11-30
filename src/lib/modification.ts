// Modification of a document held by one person (O-12, owner's answer of 30 November 2026): « La personne qui modifie
// un document doit bloquer la modification par d'autres personnes et une autre demande de modification ne peut être
// ouverte sur un même document si une modification est déjà en cours. […] Seule la personne qui est "propriétaire de la
// modification" pourra remettre le fichier en base et lancer le workflow de validation. » Several people working on the
// file together share it outside Codex (a OneDrive Codex does not manage); the holder files it back.
//
// The modification in progress is the document's open revision (one at most: index revisions_one_open); its holder is
// `revisions.holder_id`. Pure rules here, read by lib/actions.ts (uploads, approval request, change request, take,
// release, cancellation), lib/queries.ts and the record (src/app/documents/[id]/page.tsx).

import type { Translate } from '@/i18n';

/** What the holder of a modification may do that nobody else may: upload a working version, send it for approval. */
export type HoldIssue = 'free' | 'other' | null;

/**
 * Whether `userId` holds the modification `rev` (an open revision): null if so; 'free' when nobody holds it (released,
 * someone in the drafting circle takes it first); 'other' when someone else does.
 */
export function holdIssue(userId: string, rev: { holderId: string | null }): HoldIssue {
  if (!rev.holderId) return 'free';
  return rev.holderId === userId ? null : 'other';
}

/** The refusal of an upload or an approval request by someone who does not hold the modification. */
export function holdIssueText(tr: Translate, issue: Exclude<HoldIssue, null>, holder: string | null, sinceF: string): string {
  if (issue === 'free') return tr('Nobody holds the modification of this document: take it before uploading a working version or requesting approval.');
  return tr('Modification held by {name} since {date}: only this person uploads the file and requests approval.').replace('{name}', holder ?? '—').replace('{date}', sinceF);
}

/**
 * Refusal of a change request while a modification is in progress (O-12): another one cannot be opened on the same
 * document. The holder is named only to the drafting circle (`holder`, D-14); others learn only that one is in progress.
 */
export function modificationInProgressText(tr: Translate, open: { letter: string } | null, holder: string | null): string {
  const base = tr('A modification is already in progress on this document: another change request cannot be opened until it ends.');
  if (!open) return base;
  return `${base} ${tr('Revision {letter} held by {name}.').replace('{letter}', open.letter).replace('{name}', holder ?? tr('nobody#holder'))}`;
}

/** Statuses of an open revision a holder may hold (check revisions_holder_open). */
export const HELD_STATUSES = ['draft', 'in_review'] as const;

export function isHeldStatus(status: string | null | undefined): status is (typeof HELD_STATUSES)[number] {
  return (HELD_STATUSES as readonly string[]).includes(status ?? '');
}

/**
 * What the viewer may do about the modification in progress, on the record: `take` it when nobody holds it (a member of
 * the drafting circle who may upload); `release` it, as its holder; `force` its release, as a records manager who does
 * not hold it (reason required); `cancel` it, as its holder or a records manager, while it is drafted and a revision is
 * in force (the first revision of a document is not abandoned this way). The lock and the permissions are checked apart.
 */
export function holdActions(
  viewer: { userId: string; recordsManager: boolean; mayWork: boolean; mayUpload: boolean },
  rev: { holderId: string | null; status: string },
  hasRevisionInForce: boolean,
): { take: boolean; release: boolean; force: boolean; cancel: boolean } {
  const held = isHeldStatus(rev.status);
  const mine = !!rev.holderId && rev.holderId === viewer.userId;
  return {
    take: held && !rev.holderId && viewer.mayWork && viewer.mayUpload,
    release: held && mine,
    force: held && !!rev.holderId && !mine && viewer.recordsManager,
    cancel: rev.status === 'draft' && hasRevisionInForce && (mine || viewer.recordsManager),
  };
}

/** Longest reason kept for a release or a cancellation. */
export const HOLD_REASON_MAX = 500;
