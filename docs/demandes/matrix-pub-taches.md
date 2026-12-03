# Brouillon de demande à Matrix — publication `codex.pub_taches` (contrat `taches-v1`, Norma 2.4)

**Statut : brouillon** (3 décembre 2026). Rien n'est porté dans le `REQUESTS.md` de Matrix sans le « validé » du
propriétaire (Norma § 3). Origine : décision du propriétaire du 27 novembre 2026 (TA-1 à TA-16) : chaque outil publie ses
tâches et approbations ouvertes dans `<outil>.pub_taches`, que Matrix réunit dans `matrix.pub_taches`
(`infra/postgres/partage/97-matrix-taches.sql`, Matrix#119).

## Ce que Codex a préparé

- Table de projection `codex.published_tasks` (migration `0012_taches_publiees`, contraintes de format du contrat :
  domaines de `nature`, `state`, `result`, `priority`, de chaque élément d'`actions`, `result` seulement pour une
  approbation faite, lien `https://` ou `http://` local). Réécrite après chaque écriture de l'application et par la tâche
  planifiée « tasks » (toutes les 15 minutes, `CODEX_SCHEDULE_TASKS`).
- Contenu : « À traiter » (`myActions`, `src/lib/queries.ts`) de chaque personne liée à Clavis (`users.clavis_person_id`,
  `personne_id` = son `oid`) — étapes de circuit à décider (approbations), révisions renvoyées en rédaction, rappelées,
  à rédiger sur ECO ou jamais soumises, modifications acceptées par Vigie à reporter, revues et expirations à échéance
  (tâches) — plus ce qui en est sorti depuis moins de 30 jours (`faite`, avec `approuvee` / `refusee` pour une étape,
  ou `annulee`). Un document confidentiel, très confidentiel, d'un dossier du personnel ou d'un projet confidentiel de
  Keystone est `sensible` et titré par son seul identifiant. Phase 1 : `decision_a_distance` toujours faux.
- Requête de référence : `PUB_TACHES` de `src/server/publications/definitions.ts`, jouée par
  `tests/integration/pub-taches.test.ts` (colonnes du contrat dans l'ordre, `rowProblems` de la charte).

## Demande (proposée)

1. Définir et appliquer la vue **`codex.pub_taches`** d'après la requête de référence (`SELECT … FROM
   codex.published_tasks t`), propriétaire `matrix_gestion`, commentaire « Contrat taches-v1 (Norma 2.4) ».
2. Lien du registre : lecteur **`matrix_app`**, objet **`codex.pub_taches`**, nature **`lecture`**, raison : réunion des
   tâches et approbations de la suite dans `matrix.pub_taches`.
3. Prendre `codex.pub_taches` dans la réunion `matrix.pub_taches` dès qu'elle est conforme.

## Prérequis côté Codex en service

- `CODEX_PUBLIC_URL` posée (liens profonds absolus) ; avec `CODEX_AUTH=clavis`, le lien `lecture clavis.pub_acces` de
  `codex_app` déjà accordé (rôle relu pour chaque personne ; vue illisible : projection laissée telle quelle).

## Sans cette demande

Les tâches et approbations de Codex restent visibles dans Codex seulement (« À traiter », cloche, pastille) ; « Mes
tâches » et « Mes approbations » des autres outils ne les montrent pas.
