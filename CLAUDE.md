@norma/REGLES.md

Règles communes de la suite Atrium : copie versionnée de Norma (`norma/`, `norma/VERSION`), contrôlée par
`npm run norma:check` ; elles se changent dans le dépôt `Yhumiii27/Norma`, jamais ici. Ce fichier n'ajoute que les
règles propres à Codex.

@AGENTS.md

# Codex — GED du groupe

Codex est la gestion électronique des documents (GED) du groupe. C'est une app Next.js 16 avec PGlite (Postgres
embarqué) et Drizzle. Elle a été construite d'après la maquette Claude Design (`design/`, design system Nocturne) puis
adaptée au modèle documentaire du deck « Création de la GED ».

Elle fait partie d'un système de trois apps :
- **Keystone** : gestion de projets. Port 3000, dépôt `github.com/Yhumiii27/Keystone`.
- **Vigie** : gère les demandes et ordres de modification (ECR/ECO) et l'obsolescence. Port 3200, dépôt
  `github.com/Yhumiii27/Vigie`.
- **Codex** : ce dépôt.

Dans Codex, Keystone et Vigie sont **simulés**, via `src/server/integrations/keystone/` et `src/server/integrations/vigie/`.

L'utilisateur écrit en français : réponds en français. L'interface et les docs sont en français. Textes de
l'interface (Norma § 2, CX-N01) : chaînes sources en anglais `tr('Go to a page…')` traduites par
`src/i18n/fr.ts` (français par défaut ; `src/i18n/index.ts`, `useApp().tr`, `useI18n()` de `src/i18n/client.tsx` pour
les composants de la charte, `msg()` pour une source rangée dans une table ; contrôle `tests/unit/i18n-sources.test.ts`).
Côté serveur : `ctx.tr` (`getCtx()`), ailleurs `translatorFor(lang)` ; côté client : `useApp().tr`. Deux sources de même
anglais et de français différents se départagent par un contexte après `#`, jamais affiché (`tr('Approve#permission')`
« Valider », `tr('Approve')` « Approuver »). Tous les écrans sont passés (26 novembre 2026) : il n'y a plus de dictionnaire
à clés (`DICT`, `t.key`, `TKey` retirés de `src/lib/i18n.ts`). Une valeur codée (statut, niveau, rôle, motif d'un refus…)
se montre par sa table de `src/i18n/labels.ts` (`labelOf(tr, STATUS_LABEL, doc.status)`, ou `tr(LOCK_LABEL[lock])`
quand la table couvre tout le type) ; une règle de `src/lib` qui refuse rend la source de son message (`msg('…')`) ou
un code que sa table traduit, jamais une clé. L'aide (`/aide`) est écrite en sources anglaises dans `src/lib/help.ts`,
son français dans `src/i18n/fr-help.ts`.

## À lire avant de travailler

Ces documents sont dans le dépôt : ne redemande pas à l'utilisateur ce qui y figure. Le deck, son audit et les
décisions ont été produits dans une session locale le 7 octobre 2026 ; **ne relance pas l'audit**. Les questions
encore ouvertes sont numérotées O-01 à O-12 dans `docs/decisions.md` : on peut les reposer une fois, en citant leur
numéro, sans les trancher à la place de l'utilisateur.

| Fichier | Contenu |
| --- | --- |
| `docs/decisions.md` | **Journal des décisions de l'utilisateur** (citations exactes) et questions encore ouvertes. Les questions qui y sont tranchées ne se reposent pas. |
| `docs/fiches-decision.md` | Fiches d'aide à la décision pour O-01 à O-11 : état du code, options, effort, ce qui deviendrait irréversible, données attendues. Elles ne tranchent rien ; `docs/decisions.md` prévaut. |
| `docs/modele-cible.md` | Modèle fonctionnel qui fait foi : identifiants, révisions, confidentialité, circuits, conservation. Les propositions non confirmées qu'il contient sont signalées en tête ; en cas de doute, `docs/decisions.md` prévaut. |
| `docs/audit-deck-ged.md` | Audit du deck (7 octobre 2026) : exigences, modèle de métadonnées, écarts avec Codex et leur statut actuel, architecture. |
| `docs/sources/deck-ged.md` | Texte intégral du deck. L'original est `docs/sources/creation-ged.pptx`. |
| `docs/historique.md` | Chronologie du travail : construction, audit, modèle v2, revues, app Mac, GitHub. |
| `docs/avancement-v2.md` | État d'avancement jusqu'au 24 novembre 2026 (archive : le reste à faire est dans Norma, ci-dessous). |
| `docs/postgres.md` | PostgreSQL serveur en option (`DATABASE_URL`), limites, `npm run test:pg`. |
| `docs/performances.md` | Mesures sur gros volume (`npm run seed:large`, `npm run perf`). |
| `docs/reste-a-faire.md` | Inventaire du 9 octobre 2026 (archive, remplacée le 24 novembre 2026 par la liste de Norma). |
| Norma `reste-a-faire/codex.json` | **Reste à faire de Codex** (Norma 1.2.0, `REGLES.md` § 3) : liste unique de la suite, page globale https://claude.ai/artifact/Rs7kooJdowShdYUqNS8jQf. Après chaque développement, la mettre à jour dans le dépôt Norma (PR) et republier la page. |
| `docs/registre-points-ouverts.md` | Points à arbitrer sur le registre des types (69 types, 23 familles). |
| `docs/api.md` | API d'intégration : registre, import de migration, dépôt par une application (`POST /api/documents`), webhook Vigie, lecture de l'état par les vues `pub_`. |
| `REQUESTS.md` | Boîte aux lettres : demandes des autres outils à Codex, avec leur statut et la réponse de Codex. |
| `docs/stockage-serveur.md` | Bibliothèque de documents sur notre serveur (D-28) : sauvegarde des fichiers, guide pas à pas de l'exploitant (second disque, variables, antivirus, copie hors du serveur, restauration). |
| `docs/accessibilite.md` | Accessibilité : contrôle automatisé `npm run a11y`, contrastes mesurés, ce qui reste (lecteur d'écran). |
| `README.md` | Démarrage, écrans, ce qui est réel ou simulé, organisation du code. |

## Décisions structurantes (détail et citations dans `docs/decisions.md`)

- **Codex prend tout en charge, workflows compris.** On ne passe ni par Power Automate ni par Power Apps. Seule option
  ouverte : stocker les fichiers dans une bibliothèque SharePoint gérée par Codex. SharePoint ne reçoit que le fichier,
  son nom et sa version ; toutes les métadonnées restent dans Codex (`src/lib/storage.ts`, non testé sur un vrai
  tenant).
- **Deux axes de classement : origine et rattachement.**
- **Identifiants `TYPE-CONTEXTE-SEQ`.**
  - Documents de projet : `TYPE-PROJET-SEQ`.
  - Modèles : contexte `QMS`.
  - Autres documents : code du département (interprétation de la réponse « QMS est le code pour les templates »,
    à confirmer : O-09).
  - Un document ne change jamais d'identifiant d'une révision à l'autre.
- **Révisions en lettres (A, B…) validées par un circuit.** Les versions de travail A.1, A.2… sont conservées.
- **Confidentialité : Public < Restreint < Interne < Confidentiel < Très confidentiel.**
  - Le niveau Public est réservé à certaines familles (communication, par exemple).
  - Le minimum ailleurs est Restreint.
  - Les brouillons sont visibles par le propriétaire, le modificateur désigné par un ECO, les valideurs du circuit en
    cours et les gestionnaires documentaires.
- **Circuits construits à partir des fonctions et du type de document.** Il n'y a pas d'« autorité d'approbation »
  unique.
- **Une modification tenue par une seule personne** (O-12, D-34, 30 novembre 2026) : la révision ouverte d'un document
  (une seule à la fois, index `revisions_one_open`) a un titulaire (`revisions.holder_id`, `src/lib/modification.ts`) ;
  lui seul dépose une version de travail et demande la validation, gestionnaires compris ; aucune autre demande de
  modification tant qu'elle est en cours ; fin à l'approbation, à l'annulation, par libération (titulaire) ou libération
  forcée motivée (gestionnaire). Le travail à plusieurs se fait hors de Codex (OneDrive non géré).
- **Conservation légale par type** (DPE-1, D-35) : `docs/conservation-legale.md` ; le fondement de chaque type commence
  par sa nature (« Durée légale : … » / « Aucune durée légale … », `tests/unit/legal-retention.test.ts`).
- **Demandes de modification (ECR/ECO) et obsolescence centralisées dans Vigie.** Les demandes partent de Codex pour
  les documents, de Keystone pour les sujets de projet.
- **Conservation par type de document, selon les règles d'usage.** La migration de l'existant se fera par un code
  dédié, **hors de Codex**.
- **Bibliothèque sur notre serveur, pour le moment (D-28, 2 novembre 2026)** : fichiers en stockage local sur le
  serveur de l'entreprise, SharePoint non activé (O-01 répondue pour le moment). Avec la base sur le serveur commun, Codex
  sauvegarde les fichiers lui-même (`src/lib/files-backup-core.mjs`) ; exploitation : `docs/stockage-serveur.md`.
- **Projets confidentiels de Keystone (D-33, 27 novembre 2026)** : Keystone donne la confidentialité de ses projets
  (`keystone.pub_projets.confidentialite`) et leur équipe (`keystone.pub_equipes_projets`), recopiées dans le miroir
  (`projects.confidentiality`, `project_team`) par la tâche « keystone » (`src/server/integrations/keystone/confidentiality.ts`).
  Un document d'un projet confidentiel n'existe que pour l'équipe (personne Clavis, sinon matricule ; chef de projet
  compris), gestionnaires documentaires compris : règle `projectOpenTo` / `projectGateSql` de `src/lib/access.ts`, avant
  toutes les autres ; toute requête qui contourne `readableSql` / `draftingCircleSql` pour un gestionnaire (`seesAll`)
  pose `projectGateSql` elle-même. Le directeur de portefeuille de Keystone (rôle `director` dans `clavis.pub_acces`,
  miroir `users.keystone_director` relu à chaque requête et par la tâche « keystone », décision du 30/11/2026) passe
  cette barrière pour tout projet confidentiel ; les règles de Codex s'appliquent ensuite.
- **Non tranché** : fournisseur d'authentification (O-02 ; Entra ID est proposé, pas
  confirmé), liaison avec Keystone par API ou base partagée (O-03, en partie répondue par M-01 : base commune, un
  schéma par outil, la liaison reste une API), organigramme (O-04), arbitrages du registre (O-05).

## Lancer et vérifier

```bash
npm install
npm run dev          # http://localhost:3100
npm test             # Vitest : tests/unit et tests/integration (PGlite en mémoire), ~20 s, sans serveur ni .data/
npm run typecheck && npm run lint && npm run build
npm run a11y         # après le build : axe-core dans Chromium sur une base de démo jetable (docs/accessibilite.md)
npm run a11y -- --theme light   # même contrôle en affichage clair (cookie atrium-theme)
npm run norma:check  # copie de Norma intacte, dépendances conformes à norma/dependances.json
```

- **Intégration continue** : `.github/workflows/ci.yml` rejoue `npm ci`, `npm run db:check`, typecheck, lint, tests,
  build et `npm run a11y` à chaque push et pull request.

- **Base de démo.** Sans `DATABASE_URL`, elle est créée au premier lancement dans `.data/` (PGlite, non versionné)
  puis remplie par `src/db/seed*.ts`. Pour repartir de zéro : arrêter le serveur, `npm run db:reset`, relancer.
  - `CODEX_SEED=demo` (défaut en PGlite) charge le référentiel et la démonstration ; `CODEX_SEED=minimal` ne charge que
    le référentiel (registre, fonctions, matrice des droits, organisation provisoire, acteurs système) et un
    administrateur initial (`admin`). Lu seulement sur une base vide. `CODEX_SEED_DEMO=1` (variable du serveur commun)
    vaut `demo` ; posée avec un autre `CODEX_SEED`, le serveur refuse de démarrer.
- **Serveur commun (décision M-01).** Avec `DATABASE_URL`, Codex se connecte au serveur PostgreSQL commun de la suite Atrium en
  tant que `codex_app` (base `atrium` après son renommage par Matrix, nom lu dans `DATABASE_URL`, jamais écrit en dur ; schéma `codex`, aucun accès ailleurs, aucun droit `CREATE` sur la base), pool
  `search_path=codex`, `application_name=codex`, taille `CODEX_DB_POOL`. Sur le serveur, rien n'est rempli sans
  `CODEX_SEED` ni `CODEX_SEED_DEMO=1` : la base reste vide et toutes les pages mènent à `/base-vide`, qui dit quoi
  poser. Socle, rôles et partage : dépôt Matrix (`infra/postgres/`) ; détail et écarts : `docs/postgres.md`.
  - Toutes les tables, fonctions, déclencheurs et le journal des migrations sont dans le schéma `codex`, **aussi en
    PGlite** (`src/lib/pglite-options.mjs` : `search_path` « codex, public »). Les tables se déclarent avec
    `codex.table(…)`, jamais `pgTable(…)`. L'objet `pgSchema` n'est jamais exporté : exporté, drizzle-kit ajoute un
    `CREATE SCHEMA` que `codex_app` ne peut pas exécuter. Aucune migration ne contient `CREATE SCHEMA`,
    `CREATE EXTENSION` ni `public` (`tests/unit/migrations.test.ts`).
  - Déclaration à Matrix (`src/server/integrations/matrix/`) juste après les migrations, jamais attendue ni bloquante, jamais
    pendant `next build` ; sans `MATRIX_URL`, rien n'est envoyé.
  - **Le serveur commun est en PostgreSQL 16** (décision D-27 du 22 octobre 2026), PGlite est un PostgreSQL 18 : Codex
    accepte 16 ou plus récent (`SERVER_MIN_VERSION`, `src/db/index.ts`). Rien de propre à la 17 ou à la 18 dans le code
    serveur ni dans les migrations ; `codex_fold` replie avec `pg_unicode_fast` quand la base l'a (PostgreSQL 18, PGlite),
    sinon avec ICU (`"und-x-icu"`) (`foldCollation`). La CI lance `npm run test:pg` sur `postgres:16-bookworm` et
    `postgres:18-bookworm`. Détail : `docs/postgres.md` (« Repli de la recherche selon la version »).
- **Changement de `src/db/schema.ts` : migrations incrémentales.** Depuis le lot 11 (22 octobre 2026), la base figée
  est `drizzle/0000_init.sql` (tout le schéma de Codex dans `codex`, régénérée ce jour-là) suivie de
  `drizzle/0001_partage.sql` (prérequis du partage et 7 vues `pub_`, écrites à la main d'après
  `infra/postgres/partage/40-codex.sql` du dépôt Matrix). Ne plus jamais supprimer `drizzle/` ni régénérer ou modifier
  une migration déjà commitée. Une vue `pub_` ne perd ni ne renomme jamais de colonne (sinon nouvelle vue `_v2`).
  1. Modifier `src/db/schema.ts`, puis `npm run db:generate -- --name <sujet>` : une nouvelle migration
     `drizzle/NNNN_<sujet>.sql`, qu'on relit (renommage de colonne : drizzle-kit pose la question ; données à
     reprendre : compléter le SQL à la main avant de commiter).
  2. `npm run db:check` et `npm test` (`tests/integration/migrations.test.ts` vérifie que le schéma a sa migration et
     que la chaîne de migrations donne la structure du schéma).
  3. Au démarrage (ou `npm run db:migrate`), Codex applique les migrations manquantes en une transaction, avec son
     propre migrateur (`src/db/migrations.ts` : jamais de `CREATE SCHEMA`, journal `codex.__drizzle_migrations`), après
     une sauvegarde automatique de la base PGlite (`CODEX_MIGRATION_BACKUP=off` pour s'en passer ; sur le serveur,
     `pg_dump` d'abord). Il refuse une base faite par un autre schéma. Pas de `db:reset` à faire. Retour arrière :
     `npm run restore` de cette sauvegarde avec la version précédente de Codex.
  - **Ancienne base PGlite** (tables dans `public`) : celle de cette branche au 21 octobre (chaîne 0000 à 0005,
    gardée dans `tests/fixtures/drizzle-public/`) est **reprise automatiquement** après sauvegarde : `public` devient
    `codex`, puis `0001_partage`. Toute autre (démo de `main` d'avant le 17 octobre, chaîne plus ancienne) est refusée
    avec le remède : `npm run db:reset` pour `.data`, suppression du dossier `pglite` quand `CODEX_DATA_DIR` est posé
    (app Mac, image : `rm -rf /data/pglite`).
  - Fonctions et déclencheurs (journal, version, termes de recherche) ne sont pas dans les migrations : ils sont
    reposés à chaque démarrage par `openDb()` (`src/db/index.ts`), à garder cohérents avec le schéma.
- **Évolution de `src/db/registry.ts`** (ou des fonctions de `src/db/seed-org.ts`) : `npm run registry:apply`
  (serveur arrêté) montre l'écart avec la base, `-- --apply` l'applique après une sauvegarde, journalisé. Ce qui a été
  réglé dans l'Administration est conservé ; un code n'est jamais renommé ni supprimé (un type retiré est désactivé).
- **Connexion par Clavis** (`CODEX_AUTH=clavis`, 23 novembre 2026, décision du propriétaire : une seule base, les droits
  lus dans la base) : `/auth/connexion` → Clavis (OpenID Connect, PKCE) → `/auth/retour`, jeton vérifié (`src/server/integrations/clavis/auth.ts`,
  règles `src/server/integrations/clavis/rules.ts`), personne liée à un utilisateur de Codex (`users.clavis_person_id`, créé à la première
  connexion), session chiffrée qui ne porte que l'identifiant de la personne ; le rôle (`collaborateur`, `validateur`,
  `auditeur`, `gestionnaire`) et l'ouverture de Codex sont relus dans `clavis.pub_acces` à chaque requête (`getCtx`) : un
  accès retiré ou un rôle changé dans Clavis vaut à la page suivante ; vue illisible = refus. Lectures `clavis.pub_acces` et
  `clavis.pub_personnes` (liens accordés par Matrix). Test : `tests/integration/clavis-sign-in.test.ts`.
- **Utilisateur et rôle simulés** par cookie (`CODEX_AUTH=demo`, par défaut). Par défaut : Claire Bardet, gestionnaire documentaire. Pour changer,
  cliquer sur le profil en bas de la barre latérale, puis « Simuler un utilisateur ».
- **Pas de secrets dans le dépôt.** Les variables sont décrites dans `.env.example`, et `.gitignore` exclut `.env*`,
  les clés et les dossiers de build.
- **Tests.** Vitest (`vitest.config.ts`), fichiers `tests/**/*.test.ts` ; `tests/unit/` teste les règles pures de
  `src/lib`. Un test encode `docs/decisions.md` et `docs/modele-cible.md`, pas le comportement du code : si le code
  les contredit, on le signale au lieu d'adapter le test. `server-only` y est remplacé par un module vide. Vitest
  demande Node 20.19+ ou 22.12+ (Vite 7).
  - `tests/integration/` teste les règles métier sur une base PGlite en mémoire ouverte par `openDb()`
    (`src/db/index.ts` : migrations de `drizzle/` et déclencheur du journal, sans données).
  - `tests/support/db.ts` fournit `setupDb()` (une base par fichier, vidée et remplie des données minimales de
    `fixtures.ts` avant chaque test), `currentDb()`, `fixClock()` et `setClock()`, et des aides (`addDoc`,
    `addWorkflow`…).
  - Un fichier qui appelle du code passant par `getDb()` doit simuler `@/db` pour lui rendre `currentDb()` ; sinon
    `getDb()` ouvrirait `.data/pglite`. S'il appelle des Server Actions, il simule aussi `next/headers` et
    `next/cache`, et choisit l'utilisateur avec `actAs()` (`tests/support/session.ts`). Les `vi.mock` à copier
    sont en tête de `tests/integration/locks.test.ts`.
  - PGlite sérialise les transactions : les tests « simultanés » ne prouvent pas l'atomicité entre connexions ;
    `npm run test:pg` rejoue la suite sur un PostgreSQL serveur (voir `docs/postgres.md`).

## Limites en session cloud (conteneur Linux)

- Node 20.19+ ou 22.12+ est requis (`engines` de package.json : Next 16.4 et Vite 7 pour Vitest ; la session locale
  utilise Node 26). La police Inter est dans le dépôt (`src/fonts/`, `next/font/local`, licence OFL) : le build ne
  demande plus d'accès réseau.
- Une branche cloud créée avant le 9 octobre au soir ne contient pas ces documents : `git fetch origin && git merge
  origin/main`.

- `desktop/` et `npm run app` construisent l'app Mac native (Swift, WebKit, codesign). Ils ne fonctionnent que sous
  macOS, à faire depuis la session locale. Les corrections restantes de l'app Mac sont listées dans
  `docs/avancement-v2.md`.
- Les dépôts Keystone et Vigie ne sont pas accessibles sauf s'ils sont ajoutés à l'environnement. Le registre des
  types reprend déjà la spécification documentaire de Keystone (`docs/spec/10-site-docs-mywork-settings.md` dans
  Keystone).

## Périmètre entre dépôts (règle de l'utilisateur, 22 octobre 2026)

- Le dépôt de ce logiciel est `Yhumiii27/Codex` : c'est le seul où l'on écrit, commite et pousse. Les autres dépôts
  (Keystone, Vigie, Cursus, Arche, Crucible, Matrix) se lisent seulement.
- `REQUESTS.md` reçoit les demandes des autres outils. En début de session, signaler à l'utilisateur les entrées
  OUVERTES ; ne les traiter qu'avec son accord.
- Seule écriture permise ailleurs : ajouter une entrée au `REQUESTS.md` d'un autre dépôt, après avoir présenté à
  l'utilisateur une note détaillée (dépôt cible, demande, raison, conséquence d'un refus) et reçu son « validé ».

## Échanges entre outils sur le serveur commun (décisions M-17 et M-18 de Matrix)

Détail et inventaire : `docs/postgres.md`, « Échanges avec les autres outils ».
- Codex ne lit les données d'un autre outil que par ses vues `pub_`, jamais par ses tables.
- Codex n'écrit chez un autre outil que par son API ou par une fonction `pub_` qu'il fournit, jamais par `INSERT`,
  `UPDATE` ou `DELETE` dans son schéma. Une écriture qu'un autre outil fait chez Codex passe par une API de Codex, ou
  par une fonction `codex.pub_<verbe>_<objet>` créée par migration (`SECURITY DEFINER`, `SET search_path = codex,
  pg_temp`, appelant identifié par `session_user`, règles et journal de Codex, `REVOKE EXECUTE … FROM PUBLIC`).
- Un nouveau besoin d'accès se déclare comme un lien du registre de Matrix (lecteur, objet, nature `lecture` ou
  `execution`) ; en attendant `POST /api/liens`, par une entrée courte dans le `REQUESTS.md` de Matrix. On ne demande
  plus à Matrix de recopier une vue.
- Depuis M-18 (1er novembre 2026, demande traitée le même jour), **Matrix définit, applique et possède les vues
  `pub_`** de Codex (rôle `matrix_gestion`, écran « Publications ») :
  - aucune nouvelle migration ne crée, ne modifie, ne commente ni ne supprime de vue `pub_` : elle crée les tables et
    les colonnes, et une nouvelle publication (ou une colonne de plus) se demande à Matrix. Sur le serveur, une
    migration qui recréerait une vue reprise échouerait (« must be owner of view »). `tests/unit/migrations.test.ts`
    refuse toute vue `pub_` dans une migration postérieure à `0002` ; `0001_partage` et `0002` (déjà appliquées)
    continuent de les créer en PGlite ;
  - fonction fournie : `codex.pub_editer` (M-19, migration `0004_pub_editer`, D-30), édition par la DSI depuis Matrix de
    quatre tables de référence (départements, sites, programmes, titulaires) avec les règles et le journal de Codex ;
    une nouvelle table ouverte s'ajoute par une nouvelle migration qui remplace la fonction, jamais par une modification
    de `0004` ;
  - avant de modifier ou de supprimer une colonne lue par une vue `pub_`, le signaler à Matrix (entrée dans son
    `REQUESTS.md`) : la migration échouerait, la vue en dépend. Une colonne publiée ne se retire ni ne se renomme ;
    un changement incompatible passe par une vue `…_v2`.

- **Tâches et approbations publiées à la suite** (Norma 2.4, contrat `norma/contrats/taches-v1.md`, 3 décembre 2026) :
  « À traiter » (`myActions`) de chaque personne liée à Clavis recopié dans `published_tasks` (migration 0012) par
  `src/lib/published-tasks.ts` après chaque écriture (`refresh` de `src/lib/actions.ts`) et par la tâche « tasks » ;
  requête de référence `codex.pub_taches` dans `src/server/publications/definitions.ts` (vue appliquée par Matrix,
  brouillon `docs/demandes/matrix-pub-taches.md`) ; document confidentiel ou d'un dossier du personnel : `sensible`, titré
  par son seul identifiant.
- **Tronc commun des menus, Mes tâches, Mes approbations** (Norma 2.4, `norma/charte/COQUE.md` § 2 bis, CX-N09) : bloc
  `BaseNav` sous la recherche ⌘K (`src/components/shell/Sidebar.tsx`, `BASE_PATHS` : Accueil `/`, Mes tâches `/mes-taches`,
  Mes approbations `/validations` — vue « Toute la suite », vue d'arrivée de l'écran —, Documents `/explorateur`, Mes
  documents `/mes-documents` → recherche, facette Propriétaire) ; pastilles = « À traiter » (bell) + autres outils
  (`otherToolsCounts`). Lignes : `src/lib/suite-tasks.ts` (`personTasks` : « À traiter » vivant et `published_tasks`
  clos, toujours montrés, à la place des lignes de Codex relues dans Matrix) et `src/server/integrations/matrix/tasks.ts`
  (`matrix.pub_taches` filtrée sur `users.clavis_person_id`, aussi `pour_le_compte_de`, bandeau d'après
  `matrix.pub_taches_sources` ; vue illisible = bandeau « Matrix : source indisponible ») ; `CODEX_SUITE_TASKS` off |
  simulation | views (défaut : simulation avec `CODEX_AUTH=demo`, off avec Clavis). Phase 1 : rien ne se décide dans ces
  listes, chaque ligne s'ouvre là où elle se traite. Français de `TACHES_FR` repris tel quel (`NORMA_TASKS_FR` de
  `src/i18n/fr.ts`) : « À traiter » de Codex s'écrit `'To do#todo'`.

- **Barre latérale à un niveau** (Norma 3.4, `norma/charte/COQUE.md` § 2 quater, CX-N11, 16 décembre 2026) : barre fixe ;
  tronc commun, puis une icône par ligne (`RailSections` de `src/components/shell/Sidebar.tsx` : Recherche et Archivage
  et rétention en entrées, Départements et Administration — ses 7 onglets — en sections), la personne seule au pied (son
  menu : Simuler un utilisateur ou Se déconnecter, puis l'application liée Keystone) ; Aide et Notes de conception dans le
  bouton d'aide des en-têtes (`HelpMenu`) ; lignes par rôle (`nav-model.ts`) contrôlées par `railProblem`
  (`tests/unit/rail.test.ts` : 10 au plus).

## Conventions

- **Fidélité à la maquette** : `design/GED Groupe.dc.html`, Nocturne copié dans `src/app/nocturne.css`, un CSS module
  par écran.
- **Affichage sombre / clair** (Norma 1.0 ; nom de Norma 3.0, l'ancien nom lu à défaut pendant la transition, jamais écrit) : cookie `atrium-theme` lu par `src/app/layout.tsx`, qui pose `data-theme`
  sur `<html>` ; paire langue / affichage `src/components/shell/Prefs.tsx` (`PrefsStack` de la charte : FR | EN au-dessus de sombre | clair, dernier élément de l'en-tête de page). Le bloc clair de
  `src/app/nocturne.css` est celui de `norma/charte/nocturne.css` (mêmes valeurs, `tests/unit/theme.test.ts`). Une
  couleur en dur se remplace par une variable ; un écart propre au thème clair s'écrit `:root[data-theme="light"] …`
  (`:global(...)` dans un CSS module).
- **État d'écran dans l'URL** : onglets, filtres et sélection.
- **Coque (Norma § 7)** : icônes Phosphor par `src/components/ui/Icon.tsx` (un nom de rôle → un glyphe de
  `@phosphor-icons/react/dist/ssr`) ; recherche de pages ⌘K / Ctrl+K sous la marque de la barre latérale (écrans,
  Aide, onglets de l'Administration, pages de département) ; tout formulaire s'ouvre dans un panneau latéral
  (`Modal`, `src/components/dialogs/Modal.tsx`, aspect du `Drawer` de la charte), fermé au succès par `useSubmit`.
- **Logo de Codex** (Norma 2.3, `norma/charte/COQUE.md` § 8 bis) : `<ToolLogo code="codex" />` de
  `@norma/charte/ds/ToolLogo` dans la marque de la barre latérale (26 px, `src/components/shell/Sidebar.tsx`) et de la barre
  supérieure (20 px, `src/components/shell/Shell.tsx`) ; favicon `src/app/icon.svg`, copie de `norma/charte/logos/codex.svg`.
- **Connecteurs** (Norma § 5) : un dossier par outil sous `src/server/integrations/` (`keystone/`, `vigie/`,
  `matrix/`, `arche/capex.ts`, `clavis/auth.ts` et `rules.ts`). Une source illisible est un état, jamais une erreur
  de page (CAPEX : miroir gardé, tâche « ignorée » ; Vigie : demande simulée).
- **Mutations** : toutes dans `src/lib/actions.ts` (Server Actions), avec contrôle des droits côté serveur.
- **Lectures et visibilité** : lectures dans `src/lib/queries.ts`, visibilité dans `src/lib/access.ts`.
- **Git** : dépôt privé `github.com/Yhumiii27/Codex`, branche par défaut `main`. On travaille sur une branche et on
  écrit les messages de commit en français. Ne jamais mettre d'adresse e-mail personnelle dans le dépôt.
