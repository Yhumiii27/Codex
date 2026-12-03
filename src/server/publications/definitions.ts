// Reference queries of the publications of Codex that Matrix defines and applies (decision M-18: no migration of Codex
// creates, changes or drops a pub_ view since 0002). Matrix copies the query into its register of publications; the tests
// run it against a migrated database (tests/integration/pub-taches.test.ts), so that a change of a table it reads shows.
// The views created by 0001_partage and 0002 stay as applied (docs/postgres.md « Partage des données »).

/** Columns of codex.pub_taches v1, in order (norma/contrats/taches-v1.md § 2; norma/charte/ds/task-rules.ts PUB_TACHES_COLUMNS). */
export const PUB_TACHES_COLUMNS = [
  'outil', 'tache_id', 'nature', 'type', 'type_libelle', 'type_libelle_en', 'objet_ref', 'titre', 'personne_id',
  'pour_le_compte_de', 'etat', 'resultat', 'echeance', 'priorite', 'actions', 'decision_a_distance', 'sensible',
  'projet', 'site', 'filiale', 'lien', 'version', 'cree_le', 'maj_le',
] as const;

/**
 * codex.pub_taches — contract taches-v1 (Norma 2.4): « À traiter » of every person linked to Clavis (approval steps,
 * revisions to draft again or to send, accepted changes to graft, reviews and expiries falling due) and what left it in the
 * last 30 days, one row per item and person, from the projection codex.published_tasks (src/lib/published-tasks.ts). A
 * document confidential, very confidential, of a personnel file or of a confidential Keystone project is `sensible` and
 * titled by its ID only. Phase 1: no decision from another tool (`decision_a_distance` false), no stand-in
 * (`pour_le_compte_de` null: a delegated step is the delegate's own), no site nor subsidiary of Matrix on a document.
 * Reader: matrix_app (link `lecture`).
 */
export const PUB_TACHES = `SELECT 'codex'::text        AS outil,
       t.task_id            AS tache_id,
       t.nature             AS nature,
       t.type               AS type,
       t.type_label         AS type_libelle,
       t.type_label_en      AS type_libelle_en,
       t.object_ref         AS objet_ref,
       t.title              AS titre,
       t.person_id          AS personne_id,
       NULL::uuid           AS pour_le_compte_de,
       t.state              AS etat,
       t.result             AS resultat,
       t.due_on             AS echeance,
       t.priority           AS priorite,
       t.actions            AS actions,
       false                AS decision_a_distance,
       t.sensitive          AS sensible,
       t.project_code       AS projet,
       NULL::text           AS site,
       NULL::text           AS filiale,
       t.link               AS lien,
       t.version            AS version,
       t.created_at         AS cree_le,
       t.updated_at         AS maj_le
FROM codex.published_tasks t`;

/** Every reference query, by view name (schema codex). */
export const PUBLICATIONS = { pub_taches: PUB_TACHES } as const;
