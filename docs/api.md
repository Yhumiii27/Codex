# API d'intégration de Codex

Points d'entrée prévus par `docs/modele-cible.md` §1 pour les applications voisines :

| Point d'entrée | Méthode | Consommateur | Authentification |
|---|---|---|---|
| `/api/registry` | `GET` | Keystone | aucune par défaut (lecture seule, réseau du groupe) ; jeton `CODEX_REGISTRY_TOKEN` s'il est défini |
| `/api/import` | `POST` | outil de migration | jeton `CODEX_IMPORT_TOKEN` et/ou signature `CODEX_IMPORT_SECRET` |
| `/api/documents` | `POST` | applications du groupe (Arche, Ingenium…) | jeton propre à chaque application `CODEX_DOCUMENTS_TOKENS` (transition : jeton commun `CODEX_DOCUMENTS_TOKEN`) et/ou signature `CODEX_DOCUMENTS_SECRET` |
| `/api/documents` (enregistrements), `/api/documents/{id}/file`, `/api/documents/{id}/destroy` | `POST`, `GET`, `POST` | Cursus (dossier du personnel, demande « lot 16 ») | jeton `CODEX_CURSUS_TOKEN` (obligatoire) et signature `CODEX_CURSUS_SECRET` si elle est définie |
| `/api/integrations/vigie` | `POST` | Vigie (webhook) | jeton `VIGIE_WEBHOOK_TOKEN` et/ou signature `VIGIE_WEBHOOK_SECRET` |
| `/api/health` | `GET`, `HEAD` | supervision | aucune (200 ou 503, sans détail : `docs/exploitation.md`) |

Code : `src/app/api/registry/route.ts`, `src/app/api/import/route.ts`, `src/app/api/documents/route.ts`,
`src/app/api/integrations/vigie/route.ts`, `src/app/api/health/route.ts`, logique partagée dans `src/lib/importer.ts`
et `src/lib/import-request.ts`, authentification dans `src/lib/server-auth.ts`.

L'état d'un document (révision en vigueur, statut, circuit en cours) ne passe pas par une API : les autres outils le
lisent dans les vues `pub_` du serveur commun (`pub_documents`, `pub_revisions_document`, `pub_validations`), voir
« Lire l'état d'un document » plus bas.

## Variables d'environnement

| Variable | Rôle |
|---|---|
| `CODEX_IMPORT_TOKEN`, `CODEX_IMPORT_SECRET` | Jeton et secret de signature de `/api/import` (voir « Authentification »). Ni l'un ni l'autre : l'import est **désactivé** (503). |
| `CODEX_DOCUMENTS_TOKENS` | Un jeton par application qui dépose : paires `outil=jeton` séparées par des virgules (`arche=…,ingenium=…`), outils du registre de Norma qui peuvent déposer (`keystone`, `vigie`, `arche`, `crucible`, `clavis`, `matrix`, `modulus`, `vector`, `ingenium` ; Cursus garde `CODEX_CURSUS_TOKEN`). Le jeton désigne l'application : voir « Application identifiée par son jeton ». Posée, elle remplace `CODEX_DOCUMENTS_TOKEN`, qui n'ouvre plus le dépôt. Rotation : la même application deux fois dans la liste, ancien et nouveau jeton. |
| `CODEX_DOCUMENTS_TOKEN`, `CODEX_DOCUMENTS_SECRET` | Jeton commun (transition, tant que `CODEX_DOCUMENTS_TOKENS` n'est pas posée : l'appelant n'est pas identifié, avertissement `documents_token_shared` au démarrage) et secret de signature de `POST /api/documents`, propres à ce point d'entrée (jamais ceux de l'import). Ni jeton ni secret : le dépôt est **désactivé** (503). |
| `CODEX_MAX_FILE_MB` | Taille maximale d'un fichier, en Mo, la même pour l'import et pour les dépôts à l'écran (50 par défaut ; 250 au plus avec `CODEX_STORAGE=sharepoint`). Remplace `CODEX_IMPORT_MAX_MB`, qui n'est plus lue. |
| `CODEX_FILE_EXTENSIONS` | Extensions admises (liste complète) ; par défaut, voir le README, « Fichiers déposés ». |
| `CODEX_CLAMD`, `CODEX_CLAMD_TIMEOUT_MS`, `CODEX_CLAMD_ON_ERROR` | Analyse antivirus par clamd avant stockage ; absente : pas d'analyse. Voir le README, « Fichiers déposés ». |
| `CODEX_CURSUS_TOKEN`, `CODEX_CURSUS_SECRET` | Jeton et secret de Cursus : dépôt, lecture et destruction de ses enregistrements (voir « Enregistrements du dossier du personnel (Cursus) »). Sans jeton, ces routes sont **désactivées** (503), même avec un secret. |
| `VIGIE_WEBHOOK_TOKEN`, `VIGIE_WEBHOOK_SECRET` | Jeton et secret de signature de `/api/integrations/vigie`. Ni l'un ni l'autre : le webhook est **désactivé** (503). |
| `CODEX_REGISTRY_TOKEN` | Jeton de `GET /api/registry`. Absente (défaut) : le registre est **ouvert**, comme Keystone le lit aujourd'hui. |
| `…_NEXT` | Seconde valeur de chacune des neuf variables ci-dessus (pas de `CODEX_DOCUMENTS_TOKENS` : sa rotation liste deux fois la même application), acceptée à côté de la première pendant une rotation. |
| `CODEX_SIGNATURE_WINDOW_S` | Fenêtre de validité d'une requête signée, en secondes de part et d'autre de son horodatage (300 par défaut, de 30 à 3 600). |
| `CODEX_RATE_IMPORT`, `CODEX_RATE_DOCUMENTS`, `CODEX_RATE_CURSUS`, `CODEX_RATE_VIGIE`, `CODEX_RATE_REGISTRY` | Requêtes admises par adresse de client (600, 600, 600, 600 et 300 par minute par défaut ; voir « Limites de débit »). |
| `CODEX_RATE_TOKEN_FAILURES` | Jetons refusés admis par adresse de client sur `/api/import`, `/api/documents` et `/api/integrations/vigie` (20 par 15 minutes par défaut). |
| `CODEX_TRUST_PROXY` | `1` quand un proxy inverse placé devant Codex écrit `X-Forwarded-For` ; coupé par défaut (voir « Limites de débit »). |

Les fichiers importés vont dans le stockage actif (`CODEX_STORAGE`, voir `src/lib/storage.ts`) : disque local par défaut,
bibliothèque SharePoint en option.

Générer un jeton ou un secret : `openssl rand -base64 32`. Les mêmes valeurs sont déclarées (en commentaire) dans
`.env.example`. Un jeton ou un secret de moins de 32 caractères, ou de moins de 10 caractères différents, est refusé
au démarrage : le serveur ne démarre pas en production (`token_weak`, `docs/exploitation.md` §3).

## Conventions

- Corps et réponses en JSON (`Content-Type: application/json`), dates au format `AAAA-MM-JJ`.
- Erreur : `{ "error": "<code>", … }` avec un code stable, en anglais, destiné aux programmes.
- Authentification : jeton et/ou signature, voir « Authentification » ci-dessous.
  - ni jeton ni secret définis → **503** `{"error":"disabled"}` (le point d'entrée est fermé ; le registre reste ouvert) ;
  - en-tête absent ou jeton faux → **401** `{"error":"unauthorized"}` avec `WWW-Authenticate: Bearer realm="codex"` ;
  - signature absente, fausse, hors fenêtre ou déjà reçue → **401** `{"error":"unauthorized","reason":"signature_…"}`.
- Les réponses des points d'entrée protégés portent `Cache-Control: no-store`.
- Chaque réponse porte l'en-tête `X-Request-Id` : celui de la requête quand il est un simple jeton (lettres, chiffres,
  `. _ : -`, 128 caractères au plus), sinon un identifiant tiré par Codex. Le journal technique de Codex le porte sur
  chaque entrée écrite pendant la requête : le donner suffit pour retrouver ce qui s'est passé. Une erreur interne
  répond **500** `{"error":"internal","requestId":"…"}`, sans autre détail.
- Un jeton ou une signature refusés (401, 429) sont écrits au journal technique avec la route, l'adresse du client et
  la raison (`integration token refused`, `integration signature refused`), jamais le jeton ni la signature envoyés.
  L'adresse n'est donnée pour sûre (`client`) que derrière un proxy de confiance (`CODEX_TRUST_PROXY=1`) ;
  sinon le client a pu écrire lui-même `X-Forwarded-For`, et sa valeur est notée à part (`forwardedFor`). Un appel à
  un point d'entrée désactivé (503) est noté comme une simple information.
- Trop de requêtes → **429** `{"error":"rate_limited","retryAfter":<secondes>}` avec l'en-tête `Retry-After` (mêmes
  secondes). La requête n'a rien fait : la renvoyer après ce délai. Voir « Limites de débit ».

## Authentification

Contrat entre Codex et les serveurs qui l'appellent (`src/lib/server-auth.ts`). Ce qui est décrit ici est ce que
Codex vérifie ; la manière dont Vigie et Keystone conserveront et enverront ces valeurs n'est pas décidée (liaison :
O-03 ; retour vers Vigie : O-10), et le passage à des identifiants OAuth (client credentials) dépendra du fournisseur
d'authentification (O-02).

Chaque point d'entrée accepte deux preuves, réglées séparément ; **celles qui sont définies sont toutes exigées** :

| Point d'entrée | Jeton (`Authorization: Bearer …`) | Signature HMAC | Rien de défini |
|---|---|---|---|
| `POST /api/import` | `CODEX_IMPORT_TOKEN` | `CODEX_IMPORT_SECRET` | 503 `disabled` |
| `POST /api/documents` | `CODEX_DOCUMENTS_TOKENS` (un par application ; transition : `CODEX_DOCUMENTS_TOKEN`) | `CODEX_DOCUMENTS_SECRET` | 503 `disabled` |
| Cursus : `POST /api/documents`, `GET …/{id}/file`, `POST …/{id}/destroy` | `CODEX_CURSUS_TOKEN` (exigé : il désigne Cursus) | `CODEX_CURSUS_SECRET` | 503 `disabled` |
| `POST /api/integrations/vigie` | `VIGIE_WEBHOOK_TOKEN` | `VIGIE_WEBHOOK_SECRET` | 503 `disabled` |
| `GET /api/registry` | `CODEX_REGISTRY_TOKEN` | — (un `GET` n'a pas de corps) | ouvert |

Un jeton seul se comporte comme avant. Le registre reste **ouvert par défaut** pour ne pas couper Keystone, qui le lit
sans jeton aujourd'hui : poser `CODEX_REGISTRY_TOKEN` demande d'abord de le donner à Keystone. Protégé, il répond
`Cache-Control: private` au lieu de `public` (un cache partagé le servirait sans jeton).

### Signature

Pour une requête dont le corps brut (les octets envoyés, tels quels, partie fichier comprise en `multipart/form-data`)
est `corps` :

```
X-Codex-Timestamp: <secondes Unix, entier>
X-Codex-Signature: v1=<hex de HMAC-SHA256(secret, "<horodatage>." + corps)>
```

- L'horodatage doit être à moins de `CODEX_SIGNATURE_WINDOW_S` secondes (300 par défaut) de l'heure de Codex, avant
  ou après : au-delà, **401** `signature_expired`. Les horloges doivent être synchronisées (NTP).
- **Anti-rejeu** : une requête signée (son horodatage et son corps brut) n'est acceptée qu'une fois dans la fenêtre ; la
  même requête renvoyée, telle quelle ou avec une seule de ses signatures (rotation), reçoit **401**
  `signature_replayed`, quel que soit le processus Codex qui la reçoit (table `integration_signatures`, vidée de ce qui
  sort de la fenêtre). **Un nouvel essai doit donc être signé à nouveau**, avec un nouvel horodatage ;
  le webhook Vigie et l'import restent idempotents (même décision : 200 `alreadyApplied` ou 202 `alreadyRecorded` ;
  même référence : 409 `duplicate`).
- Les autres refus : `signature_missing` (en-tête absent), `signature_invalid` (signature fausse, horodatage mal formé,
  corps modifié). La signature est vérifiée avant toute lecture du contenu : une requête refusée n'a rien fait.
- Plusieurs valeurs `v1=` séparées par des virgules sont admises (quatre au plus) : pendant une rotation, l'émetteur
  peut signer avec l'ancien et le nouveau secret.

```bash
# Exemple : décision Vigie signée (bash, openssl)
SECRET='…'; BODY='{"requestId":"ECR-2026-001","accepted":false}'; TS=$(date +%s)
SIG=$(printf '%s.%s' "$TS" "$BODY" | openssl dgst -sha256 -hmac "$SECRET" -hex | sed 's/^.* //')
curl -s http://localhost:3100/api/integrations/vigie -H 'Content-Type: application/json' \
  -H "X-Codex-Timestamp: $TS" -H "X-Codex-Signature: v1=$SIG" --data-binary "$BODY"
```

Pour un `multipart/form-data`, signer les octets exacts du corps envoyé (avec sa frontière) : construire le corps,
le signer, puis l'envoyer tel quel (`--data-binary @corps.bin` avec l'en-tête `Content-Type` qui porte la frontière).

### Rotation

Chaque variable a une seconde valeur, `<NOM>_NEXT`, acceptée à côté de la première :
1. poser la nouvelle valeur dans `<NOM>_NEXT` et redémarrer Codex (les deux valeurs passent) ;
2. passer le client (Vigie, l'outil de migration, Keystone) à la nouvelle valeur ;
3. mettre la nouvelle valeur dans `<NOM>`, retirer `<NOM>_NEXT`, redémarrer.

Le contrôle de configuration signale un `…_NEXT` laissé seul (`rotation_incomplete`) et une même valeur sous deux noms
(`token_shared`).

### Appels sortants

Codex n'appelle Keystone par aucune API. Vers Vigie (D-31, demande D12), il ne fait pas d'appel HTTP : sur le serveur
commun, `submitChange` (`src/server/integrations/vigie/`) appelle la fonction `vigie.pub_creer_demande_modification` dans la
transaction qui écrit le miroir, dès que Matrix accorde à `codex_app` son exécution, et garde le numéro ECR que Vigie
rend ; P0V01 et P0V02 donnent « Demande non transmise ». Sans la fonction, Codex numérote la demande et la décision se
simule. `signRequest` (`src/lib/server-auth.ts`) reste disponible pour un futur appel HTTP signé.

## Limites de débit

Chaque point d'entrée compte les requêtes de chaque client dans un seau à jetons (`src/lib/ratelimit.ts`) : il en admet
d'un coup autant que sa limite, puis en regagne une à intervalle régulier (une toutes les 0,1 s pour 600 par minute).

| Point d'entrée | Variable | Par défaut | Compté par |
|---|---|---|---|
| `POST /api/import` | `CODEX_RATE_IMPORT` | 600 par minute | adresse du client, une fois le jeton vérifié |
| `POST /api/documents` | `CODEX_RATE_DOCUMENTS` | 600 par minute | adresse du client, une fois le jeton vérifié |
| routes de Cursus (dépôt, fichier, destruction) | `CODEX_RATE_CURSUS` | 600 par minute | adresse du client, une fois le jeton vérifié |
| `POST /api/integrations/vigie` | `CODEX_RATE_VIGIE` | 600 par minute | adresse du client, une fois le jeton vérifié |
| jetons ou signatures refusés (401) sur `/api/import`, `/api/documents`, `/api/integrations/vigie` et le registre protégé | `CODEX_RATE_TOKEN_FAILURES` | 20 par 15 minutes, communs aux trois | adresse du client |
| `GET /api/registry` | `CODEX_RATE_REGISTRY` | 300 par minute (les réponses 304 comptent) | adresse du client, avec `CODEX_TRUST_PROXY=1` seulement |

- Valeur `N` (par minute) ou `N/<durée>` (`30s`, `1m`, `15m`, `1h`) ; `0` ou `off` lève la limite,
  `CODEX_RATE_LIMIT=off` les lève toutes.
- **Adresse du client** : la dernière valeur de `X-Forwarded-For`. Sans proxy, Next.js la pose d'après la connexion,
  sauf si le client l'envoie lui-même : il peut alors prendre l'adresse d'un autre. `CODEX_TRUST_PROXY=1` déclare un
  proxy inverse qui écrit cet en-tête (le remplace, ou y ajoute l'adresse qu'il voit) et sans lequel Codex n'est pas
  joignable ; l'adresse n'est tenue pour fiable qu'à cette condition. Par défaut, une adresse, même forgée, ne peut
  bloquer personne d'autre :
  - les budgets d'import et de Vigie ne sont comptés qu'une fois le jeton vérifié : seul le porteur du jeton les dépense ;
  - le registre, sans jeton, n'est pas limité.
- **Jetons refusés** : au-delà du quota d'une adresse, les jetons faux reçoivent **429** au lieu de 401, jusqu'à ce
  qu'un essai soit regagné (un toutes les 45 s par défaut).
  - Sans `CODEX_TRUST_PROXY`, le bon jeton passe toujours : un tiers qui enverrait des jetons faux sous l'adresse de
    Vigie ou de l'outil de migration ne les bloque pas. Contre la devinette, c'est la longueur du jeton qui protège :
    32 octets aléatoires (`openssl rand -base64 32`) restent hors de portée.
  - Avec `CODEX_TRUST_PROXY=1`, l'adresse qui a épuisé son quota reçoit 429 **même avec le bon jeton**, qui n'est plus
    comparé : le deviner ne va pas plus vite que la limite. Un outil mal configuré qui s'obstine reste donc bloqué un
    moment après la correction de son jeton.
- **Une seule instance** : les compteurs sont en mémoire et repartent de zéro au redémarrage. Avec plusieurs instances,
  il faudrait un magasin partagé ou une limite posée au proxy (README, « Sécurité HTTP et limites de débit »).
- Pour l'outil de migration : envoyer les documents à la suite plutôt qu'en rafale, attendre `Retry-After` sur un 429
  puis renvoyer le même document (le 409 `duplicate` rend le renvoi sûr), ou relever `CODEX_RATE_IMPORT` le temps de la
  reprise.

Les routes du navigateur ont aussi leurs limites (fichiers et fiches de visa, comparaison du contenu, exports CSV,
actions qui écrivent ; voir le README) ; elles répondent 429 avec `Retry-After` et une phrase en texte dans la langue
du lecteur. Les deux routes de la fiche ajoutées pour les points 14 et 15 sont décrites à la fin de ce fichier.

---

## `GET /api/registry` — registre des types

Registre des familles et des types de documents, dont Codex est propriétaire et que Keystone lit (`docs/modele-cible.md`
§2). Lecture seule, sans session. **Sans jeton par défaut** (à n'exposer alors que sur le réseau du groupe) ;
`CODEX_REGISTRY_TOKEN` (et `…_NEXT` pendant une rotation) le réserve aux appels qui portent
`Authorization: Bearer <jeton>`, revalidation `304` comprise (voir « Authentification »).
Keystone l'appelle de serveur à serveur (pas d'en-têtes CORS).

**Cache** : `Cache-Control: public, max-age=60, must-revalidate` (`private` quand le registre est protégé par un
jeton) et un `ETag` calculé sur le contenu du registre ;
une requête avec `If-None-Match` reçoit **304** tant que le registre n'a pas changé.

**Évolutions du registre.** Le registre s'administre dans Codex (Administration › Registre des types et Fonctions &
circuits, droit « Administrer ») : création et modification complète des types, des familles et des fonctions. La
réponse suit immédiatement chaque changement (nouvel `ETag`), au plus 60 secondes plus tard pour un client qui respecte
`max-age`. Règles de stabilité sur lesquelles Keystone peut compter :
- le `code` d'un type **utilisé** (au moins un document, quel que soit son état, ou une pièce attendue sur un projet) ne
  change jamais, et ce type n'est jamais supprimé : il passe `active: false` et reste listé ;
- un type qu'aucun document n'utilise peut être renommé (nouveau `code`) ou supprimé : il disparaît alors de la
  réponse. Keystone doit tolérer la disparition d'un code qu'il ne voit plus, ou le revoir sous un autre code ;
- une famille garde sa `key` dès qu'elle contient un type ou un document, et n'est supprimée que vide ; une famille
  sans type figure dans `families` avec `types: []` ;
- une fonction garde sa clé (`circuit[].function`) dès qu'elle figure dans un circuit, a des titulaires ou a servi
  dans un circuit lancé ; ses libellés peuvent changer, et `circuit[].labels` suit ;
- les entrées dont dépendent les règles de Codex gardent leur code et leurs réglages structurants : le type `FRM`
  (modèles, contexte `QMS`) n'admet que `attachments: ["none"]` ; les fonctions `chef_projet` et `validation_client`
  restent de portée `project`, `resp_departement` de portée `department` ;
- un code de type ne reprend jamais le code d'un département, d'un projet, d'un programme de recherche ni `QMS`
  (contexte des modèles) : un identifiant `TYPE-CONTEXTE-SEQ` se lit sans ambiguïté. Les trois codes du registre
  initial qui sont aussi des départements (FIN, HSE, COM) restent tels quels : c'est le point 1 de
  `docs/registre-points-ouverts.md`, non tranché (O-05) ;
- un type créé dans Codex porte `source: "codex"`.

Les programmes de recherche (code, libellé, responsable, actif) s'administrent au même endroit, mais ne figurent pas dans
cette réponse : ils ne sont pas du ressort de Keystone, qui gère les projets.

**Débit** : avec `CODEX_TRUST_PROXY=1`, au-delà de `CODEX_RATE_REGISTRY` requêtes par adresse, **429**
`{"error":"rate_limited","retryAfter"}` avec `Retry-After` ; sans proxy de confiance, pas de limite (voir « Limites de
débit »).

```bash
curl -s http://localhost:3100/api/registry | jq '.types[] | {code, family, active}'

# Revalidation : 304 si rien n'a changé
curl -si http://localhost:3100/api/registry -H 'If-None-Match: "<valeur de l’ETag reçu>"'
```

Réponse **200** (extrait) :

```json
{
  "schema": "codex.registry/1",
  "confLevels": [
    { "key": "public", "labels": { "fr": "Public", "en": "Public" } },
    { "key": "restreint", "labels": { "fr": "Restreint", "en": "Restricted" } }
  ],
  "families": [
    { "key": "ingenierie_conception", "labels": { "fr": "Ingénierie & Conception", "en": "Engineering & Design" }, "group": "DP", "types": ["PID", "PFD", "…"] }
  ],
  "types": [
    {
      "code": "PID",
      "labels": { "fr": "P&ID (schéma de tuyauterie et d’instrumentation)", "en": "P&ID (piping and instrumentation diagram)" },
      "family": "ingenierie_conception",
      "origins": ["interne", "externe"],
      "attachments": ["project"],
      "subtypes": [],
      "circuit": [
        { "function": "referent_ingenierie", "labels": { "fr": "Référent ingénierie", "en": "Engineering lead" }, "scope": "project" },
        { "function": "chef_projet", "labels": { "fr": "Chef de projet", "en": "Project manager" }, "scope": "project" }
      ],
      "retention": {
        "years": null,
        "trigger": "asset_life", "triggerLabels": { "fr": "Durée de vie de l’actif", "en": "Asset life" },
        "disposition": "review", "dispositionLabels": { "fr": "Revue", "en": "Review" },
        "basis": "…",
        "basisEn": null
      },
      "reviewMonths": null,
      "confAllowed": ["restreint", "interne", "confidentiel"],
      "confDefault": "restreint",
      "iso": "8.3 Conception et développement",
      "clientDeliverable": true,
      "active": true,
      "source": "keystone"
    }
  ],
  "generatedAt": "2026-10-08T07:58:19.512Z"
}
```

| Champ d'un type | Contenu |
|---|---|
| `code` | Code du type, premier segment de l'identifiant `TYPE-CONTEXTE-SEQ`. |
| `labels` | Libellés FR / EN. |
| `family` | Clé de la famille (`families[].key`). |
| `origins` | Origines admises : `interne`, `externe`. |
| `attachments` | Rattachements admis : `none`, `project`, `research`, `capex` (CAPEX d'une filiale, depuis le 5 novembre 2026 : admis par chaque type qui admet `project`, et par `FIN`). |
| `subtypes` | Sous-types proposés (`{fr, en}`, 40 au plus), saisie libre possible. |
| `circuit` | Étapes d'approbation après l'auteur, dans l'ordre, par fonction (`scope` : `global`, `department`, `project`, `research`). Liste vide : approbation immédiate. |
| `retention` | Règle de conservation : durée en années (`null` : sans durée fixe), événement déclencheur, sort final, fondement (`basis`, en français) et sa rédaction anglaise (`basisEn`, `null` tant qu'elle n'est pas saisie dans Administration › Registre des types ; ajoutée le 18 octobre 2026). |
| `reviewMonths` | Périodicité de revue en mois (1 à 240), `null` sans périodicité (valeur par défaut de tous les types, en attendant les arbitrages du registre). Un document qui entre en vigueur sans date de révision la reçoit, comptée depuis sa mise en vigueur ; « Revue effectuée » sans date saisie la compte depuis le jour de la revue. |
| `confAllowed` / `confDefault` | Niveaux de confidentialité admis et niveau proposé par défaut. |
| `iso` | Clause ISO 9001 (ou `null`). |
| `clientDeliverable` | Livrable client. |
| `active` | Type proposé à la création. Un type inactif reste listé pour afficher les documents existants. |
| `source` | Origine de l'entrée du registre : `deck`, `keystone` ou `both` (registre initial), `codex` (type créé dans l'administration de Codex). |

---

## `POST /api/import` — reprise d'un document (outil de migration)

Crée **un** document par appel à partir d'un document de l'ancien système. Codex attribue l'identifiant
`TYPE-CONTEXTE-SEQ` ; la référence d'origine (`legacyRef`) est conservée comme ancienne référence du document
(`documents.aliases`) : elle reste résolue par la fiche document (`/documents/<legacyRef>`). Elle est aussi mémorisée à
part (`documents.legacy_ref`, unique) : les anciennes références contiennent également les anciens ID Codex laissés par
un reclassement, et seule cette colonne dit depuis quelle référence un document a été importé.

### Format de la requête

- `multipart/form-data` :
  - partie `meta` (obligatoire) : les métadonnées en JSON, en champ texte ou en fichier `.json` ;
  - partie `file` (facultative) : le fichier de la révision, avec son `Content-Type` (en Python :
    `files={'file': (nom, fh, 'application/pdf')}`). Sans type, ou avec un type générique (`application/octet-stream`,
    `text/plain` pour un fichier dont l'extension n'est pas `.txt`, `.csv` ou `.log`, ou qui n'en a pas), Codex le
    déduit de l'extension, comme le navigateur pour un fichier déposé à l'écran, sinon de la signature `%PDF-` ; à
    défaut, le fichier est enregistré en `application/octet-stream` et ne se télécharge que comme pièce jointe, sans
    aperçu.
- ou `application/json` : les métadonnées seules, sans fichier.

Taille maximale du fichier : `CODEX_MAX_FILE_MB` (50 Mo par défaut, 250 Mo au plus avec SharePoint), la même qu'à
l'écran, au-delà **413**. Le corps entier est lui aussi borné à cette taille plus 1 Mo (métadonnées et découpage
multipart) : refusé d'emblée si `Content-Length` la dépasse, et coupé en cours de lecture, avec 413, s'il est envoyé par
morceaux sans `Content-Length`. Pour reprendre de plus gros fichiers, relever `CODEX_MAX_FILE_MB` le temps de la
migration (redémarrage du serveur).

Le fichier passe les mêmes contrôles qu'un dépôt à l'écran (`stageFile`, `src/lib/storage.ts`), après la validation des
métadonnées et avant tout enregistrement :
- **nom** : seul compte le dernier segment du `filename` de la partie, sans caractères de contrôle ni séparateurs,
  points ou espaces finaux : `GED1/2019/proc.pdf` est enregistré `proc.pdf`, `note.hta/` est lu `note.hta` et refusé.
  C'est sous ce nom, et donc sous cette extension, que le fichier est stocké et servi ;
- **format** : son extension doit être admise (`CODEX_FILE_EXTENSIONS`, `src/lib/filetypes.ts`), et le contenu d'un
  format courant (PDF, images, Office, OpenDocument, DWG…) doit être celui qu'elle annonce : un `.docx` est un ZIP qui
  contient `[Content_Types].xml`, ou un fichier composé chiffré (flux `EncryptedPackage`) ; un `.doc` un fichier
  composé lisible ou du RTF ; un programme est refusé quel que soit son nom, des macros VBA quelle que soit
  l'extension ; un fichier sans extension n'est admis que si son contenu désigne un format admis (PDF, image, DWG).
  Refus : **415** `file_format`, avec la raison et la liste des extensions admises ;
- **antivirus** : avec `CODEX_CLAMD`, le fichier est analysé par clamd. Infecté : **422** `file_infected`, et une entrée
  « Fichier refusé (antivirus) » au journal, sous l'acteur `codex` avec la `legacyRef`. Au-delà des limites de clamd
  (`StreamMaxLength`, et avec `AlertExceedsMax` : `MaxFileSize`, `MaxScanSize`…) : **413** `scan_too_large`, sans
  `Retry-After` : renvoyer le même fichier n'y changera rien tant que ces limites ne sont pas relevées. Analyse
  impossible (clamd injoignable, délai dépassé, erreur) : **503** `scan_unavailable` avec `Retry-After: 60` (à renvoyer
  plus tard). `CODEX_CLAMD_ON_ERROR=accept` accepte ces deux derniers cas sans analyse.

Dans tous ces cas, rien n'est importé et la `legacyRef` reste libre : l'outil peut renvoyer le document corrigé.

### Métadonnées (`meta`)

| Champ | Obligatoire | Description |
|---|---|---|
| `legacyRef` | oui | Référence dans l'ancien système, unique (≤ 200 caractères). |
| `title` | oui | Titre du document. |
| `typeCode` | oui | Code d'un type **actif** du registre (`/api/registry`). |
| `department` | oui | Code du département propriétaire (3 lettres, ex. `QUA`). Un département désactivé est accepté, comme un programme clos : la reprise porte aussi sur les documents des services fermés. |
| `ownerId` | oui | Identifiant de l'utilisateur propriétaire. |
| `origin` | non | `interne` / `externe`. Défaut : première origine admise par le type. |
| `attachment` | non | `none` / `project` / `research` / `capex`. Défaut : `project` si `projectCode` est fourni, `research` si `programCode` l'est, `capex` si `capexCode` l'est, sinon `none` (ou le premier rattachement admis par le type). |
| `projectCode` | si projet | Code projet Keystone connu de Codex (ex. `HLT-026`). |
| `programCode` | si recherche | Code du programme de recherche (ex. `R2601`). Un programme désactivé (clos) est accepté : la reprise porte aussi sur les documents des programmes terminés, alors que l'écran ne le propose plus à un nouveau document. |
| `capexCode` | si CAPEX | Code d'un CAPEX qu'Arche publie (`arche.pub_capex`, ex. `CPX-APM-2026-01`), lu par Codex (tâche planifiée « CAPEX publiés par Arche ») : contexte de l'identifiant (`PID-CPX-APM-2026-01-001`). Inconnu de Codex, ou plus publié par Arche : refus `capex_unknown` ; absent : `capex_required`. |
| `subtype` | non | Sous-type (texte, 200 caractères au plus). Écrit dans la graphie du registre quand il s'y retrouve à la casse, aux accents et aux espaces près (libellé français ou anglais du type) ; une autre valeur est gardée telle quelle (la liste reste ouverte, MET-17), avec l'avertissement `subtype_unlisted`, et proposée aux administrateurs (Administration › Vocabulaires). |
| `site` | non | Clé d'un site connu, désactivé ou non. |
| `author` | non | Identifiant d'un utilisateur, sinon texte libre (auteur externe, ancien salarié…). |
| `conf` | non | `public`, `restreint`, `interne`, `confidentiel`, `tres_confidentiel`. Défaut : niveau par défaut du type ; doit être admis par le type. |
| `readers` | non | Identifiants des lecteurs désignés : documents confidentiels ou très confidentiels seulement (sinon `readers_conf`). |
| `keywords` | non | Tableau de chaînes ou liste séparée par des virgules (50 au plus, 100 caractères chacun). Lus contre le vocabulaire des mots-clés : un mot-clé connu (ou un alias, ancienne graphie ou doublon fusionné) prend la graphie du terme ; un mot-clé inconnu est **ajouté** au vocabulaire (journalisé sous l'acteur `codex`, avec la `legacyRef`), avec l'avertissement `term_added`. |
| `lang` | non | Langue du document : `fr`, `en` ou vide, quelle que soit la casse ; toute autre valeur est refusée (`invalid_lang`). |
| `revision` | non | Lettre de la révision reprise : `A` (défaut), `B`, … `Z`, `AA`… |
| `status` | non | `in_force` (défaut) ou `draft`. |
| `inForceAt` | non | Date de mise en vigueur de la révision (`status: in_force`). Défaut : `issuedAt`, sinon le jour de l'import. |
| `issuedAt` | non | Date d'émission (première mise en vigueur du document). Défaut : `inForceAt`. |
| `createdAt`, `modifiedAt` | non | Dates de création et de dernière modification dans l'ancien système. |
| `reviewDueAt`, `expiresAt` | non | Dates de révision et d'expiration. |
| `comment` | non | Commentaire de la version de travail. Défaut : « Reprise de <legacyRef> ». |

Champs selon le contexte (ignorés, avec un avertissement, quand le contexte ne s'applique pas) :

| Contexte | Champs |
|---|---|
| Externe | `sourceOrg` (**obligatoire**, 300 caractères au plus, lu contre le vocabulaire des organismes sources comme `keywords` : terme connu dans sa graphie, terme inconnu ajouté avec `term_added`), `externalRef`, `receivedAt` |
| Projet | `projectPhase`, `workPackage`, `discipline` |
| Recherche | `researchTheme`, `studyId`, `ipStatus` |
| Interne | `processOwnerId` (identifiant utilisateur) |

### Règles appliquées

Les mêmes que la création depuis l'interface (`validateFields` dans `src/lib/actions.ts`) : le type existe et est
actif, il admet l'origine, le rattachement et le niveau de confidentialité ; le projet ou le programme existe ; un
document externe a un organisme source ; département, site, propriétaire et lecteurs existent. Toutes les erreurs sont
renvoyées ensemble.

Les dates sont des jours `AAAA-MM-JJ` (un horodatage ISO garde son jour ; l'année 0000 est refusée) et doivent se
suivre (`src/lib/dates.ts`), contrôlées telles qu'elles seront enregistrées, valeurs par défaut comprises (`issuedAt`
vaut `inForceAt` pour une révision déjà en vigueur) :
- `inForceAt` n'est pas antérieure à `issuedAt` (`effective_before_issued`, sur `inForceAt`) ;
- `expiresAt` est postérieure à `issuedAt` (`expires_before_issued`) et à `inForceAt` (`expires_before_effective`) ;
- `reviewDueAt` est postérieure à `issuedAt` (`review_before_issued`) ;
- `receivedAt` n'est ni future (`received_in_future`) ni postérieure à `issuedAt` (`received_after_issued`) ;
- sans `issuedAt`, un document pas encore émis le sera au plus tôt à `inForceAt` à venir ou, pour un brouillon, le
  jour de l'import : `reviewDueAt` est postérieure à ce jour (`review_before_first_issue`), comme `expiresAt` pour un
  brouillon (`expires_before_first_issue`).

« Postérieure » s'entend au sens strict : une expiration ou une révision le jour de l'émission est refusée ; une
réception ou une mise en vigueur le jour de l'émission est admise. Le message de chaque problème donne la date à
respecter.

### Ce que crée l'import

- le document, avec l'identifiant suivant libre pour le couple (type, contexte), la classe de conservation du type et
  `legacyRef` en ancienne référence et en référence d'origine (`legacy_ref`). Une `legacyRef` déjà au format
  `TYPE-CONTEXTE-SEQ` du document (même type, même contexte, même largeur de numéro) et libre devient son identifiant.
  Le numéro d'une `legacyRef` de la forme `TYPE-CONTEXTE-SEQ`, quel que soit le type, n'est ensuite jamais attribué à
  un autre document ;
- **une** révision avec la lettre demandée (les révisions antérieures restent dans l'ancien système ; la prochaine
  révision ouverte dans Codex prendra la lettre suivante) :
  - `status: in_force` → révision **En vigueur** à `inForceAt` ; si cette date est future, la révision est **Approuvée**
    avec cette date d'effet et passe en vigueur automatiquement le jour venu ;
  - `status: draft` → révision **Brouillon** ;
- la version de travail n° 1 de cette révision, qui porte le fichier. Le fichier est déposé dans le stockage avant
  la transaction, sous un nom provisoire, puis renommé `{ID}_{lettre}.{ext}` (ex. `PID-HLT-026-002_C.pdf`), ou
  `{ID}_{lettre}.1.{ext}` pour un brouillon ; un import refusé le supprime. Un brouillon sans fichier n'a pas encore de
  version de travail ;
- le statut affiché du document (via `refreshHeadline`) et une entrée **Import** au journal d'audit, au nom de
  l'utilisateur système `codex`.

L'import ne crée pas de liens entre documents (« remplace », « voir aussi ») : le corps n'a pas de champ pour eux, et
en ajouter un serait un contrat à définir avec l'outil de migration (O-11). Les liens entre documents repris
s'ajoutent depuis leurs fiches (section « Documents liés »).

Un export complet de Codex (`docs/export.md`) donne, dans `import/documents.json`, le `meta` de chaque document et le
fichier à envoyer avec lui : un autre Codex peut ainsi reprendre ses documents par ce point d'entrée, une révision par
document, en gardant leurs identifiants quand ils sont libres.

### Simulation (`?dryRun=1`)

`POST /api/import?dryRun=1` (ou `?dryRun=true`) fait **tous** les contrôles de l'import sans rien enregistrer :
authentification (jeton, signature), limite de débit, corps et taille, fichier (nom, format, contenu, taille, analyse
antivirus si `CODEX_CLAMD` est défini), métadonnées et règles du registre, rejeu (`legacyRef` déjà importée ou
identifiant Codex), identifiant attribué et avertissements. Elle sert à l'outil de migration à vérifier un lot avant de
l'envoyer pour de bon.

- **Réponse** : **200** `{"dryRun":true,"id":"<ID prévu>","warnings":[…]}` ; les refus sont ceux de l'import, avec les
  mêmes codes et les mêmes corps (400, 401, 409, 413, 415, 422, 429, 503, 500). Les avertissements sont ceux que
  l'import donnerait : `term_added` annonce le terme qui **serait** ajouté au vocabulaire, `duplicate_file` le document
  dont le fichier en vigueur est identique.
- **Rien n'est écrit** : le fichier est contrôlé en mémoire et n'est pas déposé dans le stockage ; l'import est exécuté
  dans une transaction annulée à la fin (comme la simulation de reprise de l'Administration, `src/lib/transfer.ts`) :
  ni document, ni révision, ni version, ni compteur d'identifiants, ni terme de vocabulaire, ni entrée au journal
  d'audit. Un fichier infecté reçoit le même **422** `file_infected`, mais n'est **pas** journalisé (seulement au
  journal technique, `infected file refused, not journaled (dry run)`). Le journal technique note la simulation
  (`import simulated (dry run), nothing written`, avec la `legacyRef` et l'identifiant prévu). Seules traces en base :
  la mémoire anti-rejeu d'une requête signée (table `integration_signatures`, comme pour toute requête signée) et
  l'avance des séquences de clés internes de PostgreSQL, sans effet visible.
- **Identifiant prévu** : c'est celui que l'import donnera si rien ne change entre-temps. Il n'est **pas réservé** : un
  document créé dans Codex ou un autre import du même type et du même contexte peut le prendre, et l'import reçoit
  alors le numéro suivant. Le `201` de l'import fait foi.
- **Mêmes contrats** : aucun champ de plus n'est accepté (ni état, ni gel juridique, ni approbation d'origine, ni
  plusieurs révisions : points 99 et 106 de [reste-a-faire.md](reste-a-faire.md)), mêmes limites de taille et de
  débit (une simulation compte comme un import), mêmes jetons.
- **Paramètres** : `dryRun` est le seul paramètre admis, avec les valeurs `1`, `true` (simulation), `0`, `false`
  (import, comme sans paramètre). Tout autre paramètre ou valeur (`?dryrun=1`, `?dryRun=yes`, `dryRun` répété) est
  refusé, avant la lecture du corps, par **400** `{"error":"invalid_query","param":"<nom>"}` : une faute de frappe ne
  doit pas importer pour de bon ce qui devait être simulé.
- **Signature** : elle couvre l'horodatage et le corps, **pas** l'adresse ni le paramètre `dryRun`. Une requête signée
  n'étant acceptée qu'une fois (anti-rejeu), la même requête renvoyée sans `?dryRun=1` est refusée (`401`
  `signature_replayed`) : l'import qui suit une simulation est signé à nouveau, avec un nouvel horodatage.

### Réponses

| Code | Corps |
|---|---|
| **201** | `{"id","revision","version","status","file","href","warnings"}` + en-tête `Location: /documents/<id>` |
| **200** | `{"dryRun":true,"id","warnings"}` : simulation (`?dryRun=1`), rien n'est enregistré ; voir « Simulation » |
| **400** | `{"error":"validation","issues":[{field,code,message}],"warnings":[…]}` ; ou `invalid_json`, `meta_required`, `invalid_body`, `file_not_a_file` ; ou `{"error":"invalid_query","param"}` : paramètre d'adresse autre que `dryRun`, ou valeur de `dryRun` non admise |
| **401** / **503** | jeton absent ou faux, signature absente, fausse, hors fenêtre ou déjà reçue (`reason`, voir « Authentification ») / import désactivé |
| **409** | `{"error":"duplicate","id":"<ID existant>"}` : `legacyRef` déjà importée ; `id` est l'identifiant actuel du document repris, même s'il a été reclassé depuis. Vérifié avant la validation : un document déjà repris répond 409 même si le registre a changé depuis (type désactivé…). |
| **409** | `{"error":"ref_is_codex_id","id":"<ID>"}` : `legacyRef` est l'identifiant Codex, actuel ou ancien (gardé en alias après un reclassement), d'**un autre** document, qui n'a pas été importé depuis elle ; `id` est l'identifiant actuel de ce document. Ce n'est pas un rejeu : l'outil ne doit pas enregistrer cette correspondance. |
| **413** | `{"error":"too_large","maxBytes"}` : fichier ou corps trop volumineux |
| **413** | `{"error":"scan_too_large"}` : fichier au-delà des limites de l'analyse antivirus (taille ou contenu imbriqué) ; rien n'est importé, et le renvoyer ne changera rien avant que les limites de clamd soient relevées |
| **415** | `{"error":"unsupported_media_type"}` : type de contenu autre que `multipart/form-data` ou `application/json` |
| **415** | `{"error":"file_format","reason","ext","allowed":[…]}` : fichier refusé ; `reason` vaut `format` (extension non admise), `signature` (contenu qui n'est pas celui de l'extension `ext`), `executable` (programme), `macros` (macros VBA) ou `no_extension` (sans extension, contenu non reconnu) ; `allowed` liste les extensions admises |
| **422** | `{"error":"file_infected","threat"}` : l'analyse antivirus a détecté `threat` ; le fichier n'est pas stocké, le refus est journalisé |
| **503** | `{"error":"scan_unavailable"}` + `Retry-After: 60` : l'analyse antivirus n'a pas pu être faite (clamd injoignable, délai dépassé, erreur) ; rien n'est importé |
| **429** | `{"error":"rate_limited","retryAfter"}` : trop d'imports depuis cette adresse, ou trop de jetons refusés (jeton faux au-delà du quota ; bon jeton aussi avec `CODEX_TRUST_PROXY=1`, voir « Limites de débit ») ; rien n'est importé |
| **500** | `{"error":"internal","requestId":"…"}` : erreur interne ; rien n'est importé. `requestId` est l'identifiant de la requête (le même que l'en-tête `X-Request-Id`), qui retrouve la cause dans le journal technique de Codex |

Codes de `issues[].code` : `required`, `invalid_type`, `too_long`, `invalid_date`, `invalid_value`, `invalid_letter`,
`unknown_type`, `unknown_department`, `unknown_site`, `unknown_user`, `type_mismatch`, `conf_not_allowed`,
`project_required`, `program_required`, `source_required`, `readers_conf`, `effective_before_issued`,
`expires_before_issued`, `expires_before_effective`, `expires_before_first_issue`, `review_before_issued`,
`review_before_first_issue`, `received_in_future`, `received_after_issued`, `invalid_lang`. Avertissements
(`warnings[].code`) : `ignored` ; `subtype_unlisted` (champ `subtype`) ; `term_added` (champs `sourceOrg`, `keywords`) :
terme ajouté au vocabulaire contrôlé, nommé dans le message (un terme inconnu n'est jamais un refus) ; `duplicate_file` (champ `file`) : le fichier envoyé a le même SHA-256 que le fichier en vigueur d'un
document existant, nommé dans le message, de niveau Public, Restreint ou Interne (jamais un brouillon, une version de
travail ni un document confidentiel, D-14) ; le document est importé quand même. L'empreinte SHA-256 du fichier
importé est gardée sur sa version de travail.

Le 409 `duplicate` rend l'outil de migration rejouable : un document déjà repris renvoie son identifiant Codex sans être
recréé. Seul ce code vaut « déjà migré ». Les imports s'enregistrent un par un, même envoyés en parallèle : deux envois
simultanés de la même `legacyRef` créent un seul document, l'autre reçoit ce 409.

### Exemples

```bash
export CODEX=http://localhost:3100
export CODEX_IMPORT_TOKEN=…

# Plan P&ID en vigueur à l'indice C, avec son fichier
curl -s -X POST "$CODEX/api/import" \
  -H "Authorization: Bearer $CODEX_IMPORT_TOKEN" \
  -F 'meta={"legacyRef":"GED1-PID-0042","title":"P&ID boucle eau glacée","typeCode":"PID","projectCode":"HLT-026","department":"ING","ownerId":"jwagner","author":"Bureau d’études Tartempion","revision":"C","inForceAt":"2025-03-12","issuedAt":"2023-01-10","projectPhase":"Etudes","keywords":["eau glacée","CVC"]}' \
  -F 'file=@./export/GED1-PID-0042_C.pdf;type=application/pdf'
# → 201 {"id":"PID-HLT-026-002","revision":"C","version":"C.1","status":"in_force","file":true,"href":"/documents/PID-HLT-026-002","warnings":[]}

# Métadonnées lues depuis un fichier JSON
curl -s -X POST "$CODEX/api/import" \
  -H "Authorization: Bearer $CODEX_IMPORT_TOKEN" \
  -F 'meta=@./export/Q-12.json;type=application/json' \
  -F 'file=@./export/Q-12.docx'

# Brouillon sans fichier (corps JSON)
curl -s -X POST "$CODEX/api/import" \
  -H "Authorization: Bearer $CODEX_IMPORT_TOKEN" -H 'Content-Type: application/json' \
  -d '{"legacyRef":"Q-12","title":"Procédure achats","typeCode":"PRO","department":"ACH","ownerId":"gcomte","status":"draft"}'
# → 201 {"id":"PRO-ACH-0001","revision":"A","version":null,"status":"draft",…}

# Simulation du même plan : identifiant prévu et avertissements, rien n'est enregistré
curl -s -X POST "$CODEX/api/import?dryRun=1" \
  -H "Authorization: Bearer $CODEX_IMPORT_TOKEN" \
  -F 'meta=@./export/GED1-PID-0042.json;type=application/json' \
  -F 'file=@./export/GED1-PID-0042_C.pdf;type=application/pdf'
# → 200 {"dryRun":true,"id":"PID-HLT-026-002","warnings":[]}

# Erreur de validation
curl -s -X POST "$CODEX/api/import" \
  -H "Authorization: Bearer $CODEX_IMPORT_TOKEN" -H 'Content-Type: application/json' \
  -d '{"legacyRef":"OLD-1","title":"Note","typeCode":"PID","department":"ING","ownerId":"jwagner","conf":"public"}'
# → 400 {"error":"validation","issues":[{"field":"conf","code":"conf_not_allowed",…},{"field":"projectCode","code":"project_required",…}],"warnings":[]}
```

---

## `POST /api/documents` — dépôt d'un document par une application du groupe

Demande d'Arche CX-03 (`REQUESTS.md`). Une application du groupe crée **un** document par appel, avec son fichier, et
reçoit son identifiant. Le document est **nouveau** : il naît en **brouillon A.1**, comme un document créé à l'écran, et
passe ensuite par un circuit de validation comme tout brouillon (`docs/decisions.md` : les révisions sont validées par
un circuit). Ce point d'entrée ne met jamais une révision en vigueur ni ne l'approuve : la reprise de l'existant reste
`POST /api/import`. Seule exception : les enregistrements du dossier du personnel que Cursus dépose avec son propre jeton,
en vigueur dès le dépôt et sans circuit (voir « Enregistrements du dossier du personnel (Cursus) » plus bas).

Mêmes conventions, même corps et même simulation (`?dryRun=1`) que l'import (voir plus haut « Format de la requête » et
« Simulation ») : `multipart/form-data` avec une partie `meta` et une partie `file`, ou `application/json` sans fichier.
Le fichier passe les mêmes contrôles (taille, format, antivirus) et les mêmes refus (413, 415, 422, 503). Authentification
propre : le jeton de l'application (`CODEX_DOCUMENTS_TOKENS`, ou pendant la transition le jeton commun
`CODEX_DOCUMENTS_TOKEN`) et/ou `CODEX_DOCUMENTS_SECRET`.

### Application identifiée par son jeton

Avec `CODEX_DOCUMENTS_TOKENS` (audit du 1er décembre 2026), chaque application a son jeton, et c'est lui qui la
désigne :

- **préfixe** : `sourceRef` commence par le code de l'application (`arche:…` pour le jeton d'Arche) ; sinon **400**
  `source_ref_caller`, vérifié avant toute recherche (une application n'apprend rien de ce qu'une autre a déposé) ;
- **gel juridique** : `legalHold: true` réservé aux applications qui en ont le droit, aujourd'hui **Arche** (demande CX-07,
  décision D-29) ; une autre reçoit **400** `legal_hold_app` ;
- **journal** : l'application est gardée avec le dépôt (`data.app` des entrées « Dépôt » et « Gel juridique ») et dans le
  journal technique (`document filed`, champ `app`) ;
- **refus** : une requête qui ne désigne aucune application (signature seule, jeton inconnu, jeton donné à deux
  applications) reçoit **401**. Le jeton commun `CODEX_DOCUMENTS_TOKEN` n'est plus accepté.

**Transition** : tant que `CODEX_DOCUMENTS_TOKENS` n'est pas posée, le jeton commun reste accepté comme avant (appelant
inconnu, préfixe et gel non contrôlés) et Codex l'écrit au démarrage (`documents_token_shared`). Pour passer : générer un
jeton par application (`openssl rand -base64 32`), le donner à chacune, poser `CODEX_DOCUMENTS_TOKENS`, puis retirer
`CODEX_DOCUMENTS_TOKEN`. Erreurs de configuration au démarrage : `documents_tokens_invalid` (paire illisible, outil
inconnu ou `cursus`), `documents_tokens_shared` (un jeton pour deux applications), `token_weak`.

### Métadonnées

Les champs de l'import (`title`, `typeCode`, `department`, `origin`, `attachment`, `projectCode`, `programCode`, `capexCode`, `conf`,
`readers`, `keywords`, `lang`, `site`, `author`, `subtype`, `reviewDueAt`, `expiresAt`, champs selon le contexte,
`comment`), avec les mêmes règles du registre, sauf :

| Champ | Obligatoire | Description |
|---|---|---|
| `sourceRef` | oui | Référence du document dans l'application qui le dépose, `<application>:<référence>` : nom de l'application en minuscules (2 à 32 caractères : lettres, chiffres, `-`, `_`), deux-points, puis la référence (200 caractères au total au plus, sans caractère de contrôle). Ex. `arche:dossier/CPX-APM-2026-01/business_case/v2`. Unique : elle rend l'appel rejouable. |
| `ownerId` ou `ownerMatricule` | l'un des deux | Propriétaire : identifiant Codex, ou matricule (`EMP-0042`), le numéro de la personne commun aux outils du groupe. Les deux donnés et différents : refus `owner_ambiguous`. |
| `sha256` | non | Empreinte SHA-256 (hexadécimal) que l'application a calculée du fichier. Vérifiée avant tout enregistrement : différente, **422** `sha256_mismatch`. Donnée sans fichier : refus `file_required`. |
| `legalHold` | non | `true` : le document naît sous **gel juridique** (demande CX-07 d'Arche, décision D-29), pour une version figée (dossier de jalon G1, G2, G3) : ni modification ni suppression, ni circuit qui avance, jusqu'à ce qu'une personne qui a le droit Archiver le lève (fiche du document, « Lever le gel juridique » ; gestionnaires documentaires dans la matrice actuelle). Le document reste un brouillon A.1 : rien n'est approuvé hors circuit. Journal : « Gel juridique » (`hold`) sous l'acteur `codex`, après le dépôt. Un booléen seulement (`invalid_type` sinon). |

Refusés (`not_allowed`), parce qu'ils n'appartiennent qu'à une reprise : `legacyRef`, `status`, `revision`, `inForceAt`,
`issuedAt`, `createdAt`, `modifiedAt`. Un document d'un CAPEX se dépose avec `attachment: "capex"` et `capexCode`
(demande CX-01, décision D-29).

### Ce que crée le dépôt

- le document, avec l'identifiant suivant libre pour le couple (type, contexte) (`TYPE-CONTEXTE-SEQ`) et la classe de
  conservation du type ; `sourceRef` est gardée comme référence d'origine (`documents.legacy_ref`, unique), **pas**
  comme ancien identifiant : `/documents/<sourceRef>` ne mène à rien ;
- la révision **A** en brouillon et, avec un fichier, sa version de travail **A.1** (`{ID}_A.1.{ext}`), commentée
  « Déposé par <application> (<sourceRef>) » ;
- une entrée au journal : « Dépôt » (`upload`), sous l'acteur système `codex`, détail `A.1 · <sourceRef>`.

Le brouillon est visible de son propriétaire et des gestionnaires documentaires, comme tout brouillon (D-14) ; son
propriétaire le soumet ensuite à validation dans Codex.

### Réponses

| Code | Corps |
|---|---|
| **201** | `{"id","revision":"A","version","status":"draft","file","href","warnings"}` (`version` : `"A.1"`, ou `null` sans fichier ; `"legalHold":true` en plus quand le gel a été posé) + `Location: /documents/<id>` |
| **200** | `{"id","href","replayed":true}` : la même `sourceRef` déjà déposée, avec le même fichier (ou sans fichier les deux fois) ; rien n'est créé. `id` est l'identifiant actuel du document. |
| **200** | `{"dryRun":true,"id","warnings"}` : simulation |
| **400** | `{"error":"validation","issues","warnings"}` ; codes en plus de ceux de l'import : `not_allowed`, `invalid_source_ref`, `owner_ambiguous`, `file_required`, `invalid_type` (`legalHold`), `source_ref_caller`, `legal_hold_app` (application identifiée par son jeton) |
| **409** | `{"error":"source_ref_reused","id"}` : la `sourceRef` a déjà servi pour un **autre** fichier ; rien n'est créé |
| **422** | `{"error":"sha256_mismatch","expected","actual"}` : le fichier reçu n'a pas l'empreinte annoncée ; rien n'est stocké |
| autres | comme l'import : 401, 503 `disabled`, 413, 415, 422 `file_infected`, 503 `scan_unavailable`, 429, 500 |

### Exemple

```bash
export ARCHE_TOKEN=…   # le jeton d'Arche de CODEX_DOCUMENTS_TOKENS
SHA=$(sha256sum business-case-v2.pdf | cut -d' ' -f1)
curl -s -X POST "$CODEX/api/documents" \
  -H "Authorization: Bearer $ARCHE_TOKEN" \
  -F "meta={\"sourceRef\":\"arche:dossier/CPX-APM-2026-01/business_case/v2\",\"title\":\"Business Case — Cadrage, v2\",\"typeCode\":\"PRO\",\"department\":\"DIR\",\"ownerMatricule\":\"EMP-0042\",\"conf\":\"interne\",\"sha256\":\"$SHA\"}" \
  -F 'file=@./business-case-v2.pdf;type=application/pdf'
# → 201 {"id":"PRO-DIR-0004","revision":"A","version":"A.1","status":"draft","file":true,"href":"/documents/PRO-DIR-0004","warnings":[]}
```

### Lire l'état d'un document

Demande d'Arche CX-04. Une application lit l'état d'un document dans les vues `pub_` du serveur commun (droits accordés
par Matrix, `infra/postgres/partage/90-droits.sql`), sans appel à Codex :

| Ce qu'il faut | Où |
|---|---|
| statut du document, révision en vigueur, révision en cours | `codex.pub_documents` : `status`, `rev_in_force`, `rev_working`, `state` (obsolète, archivé) |
| chaque révision, son statut et ses dates | `codex.pub_revisions_document` (jointure sur `doc_id`) |
| circuit en cours : étape, valideur, issue | `codex.pub_validations` (une ligne par étape ; `outcome` nul tant que le circuit court) |

Les programmes de recherche (rattachement `research`, `program_code`) sont publiés dans `codex.pub_programmes_recherche`
(`code`, `libelle`, `responsable_matricule`, `actif`), lue par Crucible (demande CX-2).

Les documents « très confidentiel » n'y figurent pas ; les lecteurs appliquent `conf`. Ces vues sont des contrats : une
colonne n'y est jamais retirée ni renommée.

### Lien profond

Demande d'Arche CX-08. Le lien d'un document est `/documents/{id}` ; c'est le contrat des liens profonds des autres
outils. Il ouvre la fiche sous l'identifiant actuel et sous tout identifiant que le document a eu (reclassement, reprise :
`aliases`), en redirigeant vers l'identifiant actuel (`tests/integration/deep-link.test.ts`). Un document que la
personne ne peut pas lire reste masqué, quel que soit l'identifiant demandé.

---

## Enregistrements du dossier du personnel (Cursus)

Demande « lot 16 » de Cursus (`REQUESTS.md`, 10 novembre 2026 ; décision D-32 de `docs/decisions.md`, choix à
confirmer). Cursus dépose dans Codex chaque pièce justificative de ses dossiers (justificatif d'absence, attestation de
formation, justificatif de note de frais…), la relit pour la servir à ses propres utilisateurs, et la détruit (pièce
jointe par erreur, terme de la conservation, effacement). Code : `src/lib/records.ts` (catégories, règles),
`src/lib/importer.ts` (dépôt), `src/lib/app-records.ts` (lecture, destruction).

**Identifiants** : `Authorization: Bearer <CODEX_CURSUS_TOKEN>` sur chaque appel, c'est ce jeton qui désigne Cursus ;
avec `CODEX_CURSUS_SECRET`, la signature est exigée en plus. Pour le dépôt, elle couvre le corps brut, comme ailleurs ;
pour la lecture et la destruction, elle couvre `<MÉTHODE> <chemin>\n` suivi du corps brut (vide pour un `GET`) :

```
X-Codex-Signature: v1=<hex de HMAC-SHA256(secret, "<horodatage>." + "GET /api/documents/DPE-RHU-0001/file\n")>
```

Ainsi deux lectures de deux pièces dans la même seconde ne passent pas pour un rejeu.

### Catégories

Un seul type, `DPE` « Dossier du personnel — enregistrement » (département `RHU`, sans circuit), publié dans
`codex.pub_types_document` ; la catégorie (`category`) en est le sous-type et fixe confidentialité et conservation.
**Durées à confirmer par le DPO.**

| `category` | Sous-type | Confidentialité | Conservation | Santé | Personne |
| --- | --- | --- | --- | --- | --- |
| `absence` | Justificatif d’absence | Très confidentiel | 5 ans après le départ | oui | oui |
| `identity` | Passeport ou visa | Très confidentiel | détruit au départ (0 an) | non | oui |
| `vaccination` | Carnet de vaccination | Très confidentiel | 5 ans après le départ | oui | oui |
| `training_certificate` | Attestation de formation | Confidentiel | 5 ans après le départ | non | oui |
| `authorisation` | Titre d’habilitation signé | Confidentiel | 5 ans après le départ | non | oui |
| `travel` | Pièce de dossier de déplacement | Confidentiel | 5 ans après le départ | non | oui |
| `expense` | Justificatif de note de frais | Confidentiel | jusqu'à `expiresAt` (10 ans après le paiement, calculé par Cursus) | non | oui |
| `expense_health` | Justificatif de note de frais (accès restreint) | Très confidentiel | jusqu'à `expiresAt` | oui | oui |
| `personal_vehicle` | Carte grise ou assurance du véhicule personnel | Confidentiel | jusqu'à `expiresAt` | non | oui |
| `opco` | Pièce de dossier OPCO | Confidentiel | jusqu'à `expiresAt` (10 ans après l'exercice) | non | aucune |
| `interview_report` | Compte rendu d’entretien signé | Confidentiel | 5 ans après le départ | non | oui |

**Pièce de dossier OPCO sans personne** (réponse du propriétaire à la question CU-037-Q1 de Cursus, 30 novembre 2026 ;
décision D-36 de `docs/decisions.md`) : un dossier OPCO finance une action de formation de l'entreprise (plan, session,
alternance), pas une personne. La catégorie `opco` ne porte donc **aucun matricule** : `subjectMatricule` y est refusé
(`record_no_subject`), `documents.subject_matricule` reste vide (contrainte `documents_record_subject_check` de la base).
Pour le reste, c'est un enregistrement comme les autres : type `DPE`, département `RHU`, Confidentiel, propriétaire
`cursus`, conservation jusqu'à `expiresAt` (10 ans après l'exercice, calculée par Cursus), relu et détruit par Cursus ;
lu dans Codex par la règle ordinaire des Confidentiel (département RHU, lecteurs nommés, gestionnaires documentaires) et
exclu des vues `pub_` avec tous les `DPE` (filtre demandé à Matrix, `docs/demandes/matrix-lot16-enregistrements.md`) :
il n'est jamais publié comme l'enregistrement d'une personne. Titre neutre : « Pièce de dossier OPCO — dossier 12 —
2026-11 » (référence du dossier dans Cursus, jamais un nom).

Un enregistrement **Très confidentiel** n'est lu, dans Codex, que par les titulaires de la fonction « Lecteur du dossier
du personnel » (`lecteur_dossier_personnel`, désignés par le service RH dans Administration › Fonctions & circuits) et
ses lecteurs nommés : ni les gestionnaires documentaires, ni le département RH. Il ne figure dans aucune des vues
`pub_documents`, `pub_revisions_document`, `pub_validations` (voir le brouillon de demande à Matrix
`docs/demandes/matrix-lot16-enregistrements.md` pour `pub_journal`). Le titre que Cursus envoie reste neutre
(« Justificatif d’absence — EMP-0042 — 2026-11 »), sans donnée de santé.

### Dépôt : `POST /api/documents` avec le jeton de Cursus

Même corps que le dépôt (multipart : `meta` + `file`), avec ces règles :

| Champ | Obligatoire | Description |
|---|---|---|
| `sourceRef` | oui | `cursus:piece/<identifiant>` (préfixe `cursus:` exigé). Rejouable : le même envoi rend le même document (200 `replayed`). |
| `title` | oui | Titre neutre, jamais une donnée de santé. |
| `category` | oui | Une des catégories ci-dessus. |
| `subjectMatricule` | oui, sauf `opco` | Matricule de la personne concernée : `EMP-0042`, ou `I…` / `E…` pour une personne sur site (`documents.subject_matricule`). Refusé pour `opco`, qui ne concerne personne (`record_no_subject`). |
| `sha256` | oui | Empreinte du fichier, vérifiée avant tout enregistrement (422 `sha256_mismatch`). |
| fichier | oui | `file_required` sans lui. |
| `expiresAt` | non | Fin de conservation calculée par Cursus quand elle ne dépend pas du départ (`AAAA-MM-JJ`). |
| `typeCode` | non | `DPE` ou absent. |
| `legalHold`, `keywords`, `lang`, `site`, `author`, `comment` | non | Comme pour tout dépôt. |

Fixés par Codex, refusés s'ils sont envoyés : propriétaire (`ownerId`, `ownerMatricule` : `record_owner` ; c'est le
compte de service `cursus`), `subtype`, `attachment`, `origin`, `readers`, `projectCode`, `programCode`, `capexCode`
(`record_field`) ; `department` autre que `RHU` (`record_department`) ; `conf` autre que celle de la catégorie
(`record_conf`) ; comme tout dépôt, `status`, `revision` et les dates de reprise (`not_allowed`). Inversement, le jeton
des autres applications ne peut ni déposer sous `cursus:` (`source_ref_app`) ni déposer un `DPE` (`record_type_app`), et
`category`, `subjectMatricule` lui sont refusés (`record_only`).

Ce que crée le dépôt : un document `DPE-RHU-nnnn` **en vigueur** dès le dépôt (révision A en vigueur, une version,
fichier `{ID}_A.{ext}`), sans circuit, que personne ne modifie dans Codex (ni métadonnées, ni lecteurs, ni conservation,
ni demande de modification ou d'obsolescence : « Enregistrement du dossier du personnel tenu par Cursus »). Journal :
« Dépôt » sous l'acteur `cursus`, détail `A · cursus:piece/<id>`.

| Code | Corps |
|---|---|
| **201** | `{"id":"DPE-RHU-0001","revision":"A","version":"A.1","status":"in_force","file":true,"href","warnings"}` |
| **200** | `{"id","href","replayed":true}` : même `sourceRef`, même fichier |
| **400** | `{"error":"validation","issues"}` ; codes ci-dessus, `category_required`, `invalid_matricule`, `record_no_subject`, `record_type_required`, `source_ref_app` |
| **409** | `source_ref_reused` : la `sourceRef` a servi pour un autre fichier |
| **410** | `{"error":"destroyed","id"}` : l'enregistrement de cette `sourceRef` a été détruit ; il ne se redépose pas |
| autres | comme le dépôt : 401, 503 `disabled`, 413, 415, 422, 429, 500 |

```bash
SHA=$(sha256sum attestation.pdf | cut -d' ' -f1)
curl -s -X POST "$CODEX/api/documents" -H "Authorization: Bearer $CODEX_CURSUS_TOKEN" \
  -F "meta={\"sourceRef\":\"cursus:piece/1042\",\"title\":\"Attestation de formation — EMP-0042 — 2026-11\",\"category\":\"training_certificate\",\"subjectMatricule\":\"EMP-0042\",\"sha256\":\"$SHA\"}" \
  -F 'file=@./attestation.pdf;type=application/pdf'
# → 201 {"id":"DPE-RHU-0001","revision":"A","version":"A.1","status":"in_force","file":true,"href":"/documents/DPE-RHU-0001","warnings":[]}
```

### `GET /api/documents/{id}/file` avec le jeton de Cursus

Le fichier tel qu'il a été déposé, entier (pas de plage, pas de paramètre : 400 `invalid_query`), avec
`Content-Type`, `Content-Length`, `X-Codex-SHA256` (l'empreinte enregistrée) et `Cache-Control: no-store` ; il est
vérifié contre son empreinte pendant l'envoi (coupé avant la fin s'il a été altéré, journalisé « Fichier altéré »).
**404** pour un document qui n'a pas été déposé sous `cursus:` (rien n'est dit de son existence), ou détruit. Chaque
lecture est journalisée (« Téléchargement », acteur `cursus`, détail `A · cursus:piece/<id>`) ; Cursus tient son propre
journal des consultations (personne, pièce, heure). `HEAD` : mêmes contrôles et en-têtes, sans lire le fichier ni
journaliser. Sans `Authorization` ni signature, la route reste celle du navigateur (session, droits de
`src/lib/access.ts`).

### `POST /api/documents/{id}/destroy`

Corps JSON `{"reason":"retrait" | "conservation" | "effacement"}` : pièce jointe par erreur, terme de la conservation,
droit à l'effacement ou anonymisation d'un dossier.

- Le document, ses révisions, versions de travail, aperçus, lecteurs nommés et liens sont supprimés, puis ses fichiers
  retirés du stockage. Une **trace sans contenu** reste (`codex.destroyed_documents` : identifiant, type, catégorie,
  `sourceRef`, date du dépôt, date de la destruction, motif, application) ; le journal note « Destruction » (acteur
  `cursus`, détail `<motif> · cursus:piece/<id>`) et garde ses entrées antérieures, qui ne portent ni titre ni fichier.
- **409** `legal_hold` sous gel juridique (rien n'est fait) ; **409** `in_use` si un circuit ou une demande de
  modification le vise (à régler dans Codex) ; **404** pour un document non déposé par Cursus ; **400** pour un motif
  absent ou inconnu.
- **200** `{"id","destroyed":true,"reason","destroyedAt"}` ; renvoyé pour un enregistrement déjà détruit :
  `{"id","destroyed":true,"alreadyDestroyed":true,"reason","destroyedAt"}` (rejouable) ; `"filesPending":n` si le
  stockage n'a pas pu retirer `n` fichiers (le contrôle des fichiers orphelins de l'Administration les retire).
- Les sauvegardes déjà faites gardent le fichier jusqu'à leur rotation (`docs/sauvegarde.md`).

---

## `POST /api/integrations/vigie` — décisions de Vigie

Vigie gère les demandes de modification (ECR/ECO) et de retrait créées depuis Codex (`requestChange`). Ce webhook lui
permet de renvoyer sa décision ; Codex l'applique dans une transaction, au nom de l'utilisateur système `vigie`
(`applyChangeDecision` dans `src/lib/lifecycle.ts`). Tant que Codex ne peut pas exécuter
`vigie.pub_creer_demande_modification` (PGlite, lien non accordé par Matrix), un gestionnaire documentaire peut aussi
simuler la décision depuis la fiche document (D-31). Vigie lit la réponse 200 `status: "implemented"` (décision
appliquée) ; 409, 404 et 400 sont pour lui des refus définitifs ; 202 `pending` : acceptation enregistrée, en attente.

### Corps

```json
{ "requestId": "ECR-2026-001", "accepted": true, "ecoRef": "ECO-2026-010", "modifierId": "jwagner", "note": "Validé en CCB du 8/10" }
```

| Champ | Obligatoire | Description |
|---|---|---|
| `requestId` | oui | Référence de la demande dans Vigie (`ECR-…`), telle que Codex l'a transmise. |
| `accepted` | oui | `true` : acceptée ; `false` : refusée. |
| `ecoRef` | non | Référence de l'ordre de modification (ECO) ; à défaut, la référence de la demande sert de référence de changement. |
| `modifierId` | non | Utilisateur désigné pour rédiger la révision (modification acceptée). Pour un refus ou un retrait, il est sans effet, mais s'il est fourni il doit désigner un utilisateur existant et non système (sinon 400 `unknown_user`, comme pour une acceptation). Pour une modification acceptée, il doit en outre pouvoir rédiger le document : droit **Déposer** (`upload`) de son rôle par défaut dans la matrice des droits (Administration › Rôles), et accès en lecture au document (confidentialité, lecteurs désignés). Sinon : 400 `modifier_not_allowed`, rien n'est enregistré, et Codex ne lui substitue pas le modificateur par défaut. Défaut : le demandeur, s'il peut rédiger le document (même contrôle) ; sinon le propriétaire. Ce défaut est déterminé quand la révision s'ouvre : pour une acceptation mise en attente (document verrouillé, révision déjà ouverte), au moment où elle s'applique. |
| `note` | non | Commentaire de décision (≤ 2000 caractères). |

### Effet

| Demande | Acceptée | Refusée |
|---|---|---|
| Modification | Codex ouvre la révision suivante en **Brouillon**, attribuée au modificateur, avec la référence ECO ; la demande passe **Appliquée**, rattachée à cette révision. Si une révision est déjà ouverte, voir « Révision déjà ouverte » ci-dessous. | La demande passe **Refusée**. |
| Retrait | Le document passe **Obsolète** ; un circuit en cours est clos (commentaire « document retiré ») et les révisions ouvertes passent **Annulées** ; la demande passe **Appliquée**. Si la demande proposait un document de remplacement, le document retiré devient « remplacé par » lui (voir ci-dessous). | La demande passe **Refusée** ; aucun lien n'est créé. |

**Remplacement proposé.** Une demande de retrait faite depuis la fiche peut proposer le document qui remplace celui-ci
(facultatif : un document actif que le demandeur peut lire). Codex le garde sur sa copie de la demande
(`change_requests.replacement_id`) ; le webhook ne le transmet pas et ne peut pas le modifier. Quand l'acceptation
s'applique (aussitôt, ou à la levée d'un verrou), Codex crée le lien « remplace » du remplaçant vers le document retiré,
au nom de `vigie`, avec la référence ECO (à défaut celle de la demande), et l'inscrit au journal des deux documents
(« Lien ajouté »). Le remplaçant est revérifié à ce moment : s'il n'est plus actif (obsolète, archivé), si l'un des
deux documents est sous gel juridique, ou si un lien « remplace » existe déjà en sens inverse, Codex ne crée ni ne
modifie aucun lien et l'écrit au journal du document retiré (« Remplacement non appliqué », avec la raison). Les
réponses du webhook n'en disent rien. Ce que Vigie devrait recevoir ou décider de ce remplacement
n'est pas défini : le contrat de Vigie reste ouvert (O-10), et rien n'est ajouté au corps décrit ci-dessus.

**Document verrouillé.** Si le document est archivé, obsolète ou sous gel juridique quand l'acceptation arrive, elle ne
peut pas s'appliquer tout de suite. Codex l'enregistre quand même : la demande passe **Acceptée**, avec la référence
ECO, le modificateur désigné et la note, et le webhook répond **202**. La décision s'applique d'elle-même, avec les
effets du tableau ci-dessus, dès que le verrou se lève : levée du gel juridique (`releaseHold`) ou restauration de
l'archive (`restoreArchived`), via `applyPendingDecision` (`src/lib/lifecycle.ts`). Un document archivé et sous gel
juridique ne peut être restauré qu'une fois le gel levé : la décision attend les deux. Sans `modifierId`, le modificateur
par défaut (voir le tableau des champs) est déterminé au moment où la décision s'applique, à la levée du gel ou à la
restauration, et non à sa réception. Le journal garde les deux temps :
« ECR-… · ✓ » à la réception, puis l'ouverture de la révision ou le retrait à l'application. La fiche document signale
la décision en attente (bandeau et onglet Demandes). Un refus, lui, s'applique toujours aussitôt. Un document obsolète
ne redevient jamais actif : une acceptation reçue pour un tel document resterait en attente.

**Révision déjà ouverte (D-26).** Une modification acceptée alors qu'une révision du document est déjà ouverte (en
brouillon, en validation, ou approuvée en attente de sa date d'effet) n'en ouvre jamais une seconde. Codex l'enregistre :
la demande passe **Acceptée**, avec la référence ECO, le modificateur désigné et la note, et le webhook répond **202**
avec `"reason":"revision_open"` et l'indice de la révision ouverte (`revision`). Personne n'a de choix à faire : par
défaut, la modification **attend**. Elle ouvre la révision suivante, avec les effets du tableau ci-dessus, dès que la
révision ouverte entre en vigueur (dernière approbation de son circuit, approbation immédiate d'un type sans circuit, ou
date d'effet atteinte) ou est annulée (`putInForce` et `cancelOpenRevisions`, `src/lib/lifecycle.ts`). Tant que la
révision ouverte est en brouillon et que le document n'est pas verrouillé, un gestionnaire documentaire ou l'auteur de
cette révision (son modificateur désigné, à défaut le propriétaire), avec le droit **Modifier**, peut à la place la
**greffer** sur cette révision (Server Action `graftChange`, `src/lib/actions.ts`) : la révision garde son modificateur
et porte aussi la référence ECO ; la demande passe **Appliquée**, rattachée à cette révision, avec pour modificateur
celui de la révision ; le journal inscrit « Greffe d'une modification » (« ECO-… → B », suivi du modificateur désigné
par Vigie écarté s'il y en avait un autre). En validation ou approuvée, la révision ne reçoit plus de greffe : la
modification attend. Une révision peut ainsi porter plusieurs ECO (`change_requests.revision_id`). Une demande de
modification peut d'ailleurs être faite depuis Codex pendant qu'une révision est ouverte ; les autres refus restent
(document non en vigueur, verrouillé, demande déjà en cours). Le verrou et la révision ouverte se cumulent : sur un
document verrouillé, rien ne s'applique ni ne se greffe avant la levée du verrou, puis la modification attend encore la
révision ouverte. Aujourd'hui, seul un retrait accepté annule une révision ouverte, et il rend le document obsolète : une
modification n'y attend jamais (une seule demande en cours par document), et un document obsolète ne change plus.
Hors du cercle de rédaction, ni la référence ECO, ni le modificateur, ni la révision d'une modification en attente,
greffée ou appliquée à une révision qui n'est pas encore en vigueur ne sont montrés (D-14), et une modification greffée
y reste affichée **Acceptée** tant que la révision qui la porte est ouverte : rien ne trahit la greffe. Si cette
révision est annulée (retrait accepté), la modification y est affichée **Appliquée**, comme celle qui avait ouvert la
révision. Le modificateur désigné par Vigie pour une modification en attente entre dans le cercle de rédaction (D-14 :
« qui modifiera un document via une ECO ») : il voit la révision ouverte, mais n'y dépose pas et ne la soumet pas, et
cette désignation ne compte pas dans le contrôle de son droit de rédiger. Vigie n'est prévenu ni de la greffe ni de
l'application différée (O-10).

**Modificateur désigné qui perd le droit de rédiger.** Avec `modifierId`, le droit de rédiger est contrôlé à la
réception de la décision (400 `modifier_not_allowed` sinon), puis de nouveau quand une acceptation mise en attente
s'applique, car les droits ont pu changer entre-temps (matrice des droits, confidentialité, lecteurs désignés). Si le
modificateur désigné ne peut plus rédiger le document à ce moment-là, la décision s'applique quand même, pour le
modificateur par défaut (voir le tableau des champs) : la levée du gel ou la restauration n'est pas bloquée et la
décision ne reste pas en attente sans issue. Le modificateur par défaut est contrôlé à son tour. S'il ne peut pas
rédiger non plus (le propriétaire, à défaut du demandeur, sans droit de dépôt), la révision s'ouvre quand même pour lui,
comme pour toute acceptation sans `modifierId` ; c'est aussi le cas quand le propriétaire est la personne écartée. Un
gestionnaire documentaire peut encore y déposer des versions de travail, si son rôle a le droit Déposer. Ce
remplacement n'est jamais silencieux, y compris dans ces deux cas :
- le journal du document l'inscrit, au nom de `codex` : « ECO-… · modificateur écarté → modificateur effectif », suivi
  de « (Droit requis : Déposer) » si le modificateur effectif ne peut pas rédiger le document non plus. La ligne est
  rattachée à la révision ouverte et suit sa visibilité, comme l'ouverture de la révision (`readerMaySeeEntry`,
  `src/lib/access.ts`) : réservée au cercle de rédaction tant que la révision n'est pas en vigueur, elle est ensuite
  visible de tous les lecteurs du document, avec le nom de la personne écartée ;
- la demande indique le modificateur effectif ;
- la personne qui lève le gel ou restaure l'archive en est avertie par un message, si elle fait partie du cercle de
  rédaction (c'est le cas d'un gestionnaire documentaire). Le message est différent quand le modificateur effectif ne
  peut pas rédiger le document : il dit que ni le modificateur désigné ni le modificateur par défaut ne le peuvent.

Une acceptation qui attendait une révision ouverte suit la même règle quand elle s'applique à la mise en vigueur ou à
l'annulation de cette révision : elle est alors appliquée au nom de `vigie`, sans personne à avertir par message ; le
journal en garde trace. Vigie n'en est pas prévenu (O-10). Appliquer la décision plutôt que la laisser en attente est un
choix proposé, non confirmé (`docs/decisions.md`).

Les mêmes règles s'appliquent à la décision simulée depuis la fiche document (`applyChangeDecision`). Le contrôle du
modificateur est le même pour les deux (`mayDraft`, `src/lib/lifecycle.ts`) ; le dialogue de simulation ne propose que
les personnes qui peuvent rédiger le document, et un refus y est affiché comme erreur, sans repli sur le défaut.

### Statuts d'une demande

| Statut (`change_requests.status`) | Libellé | Sens |
|---|---|---|
| `submitted` | Transmise à Vigie | En attente de la décision de Vigie. Une seule demande `submitted` ou `accepted` par document. |
| `rejected` | Refusée | Vigie a refusé ; rien n'a changé. |
| `accepted` | Acceptée | Vigie a accepté, mais la décision ne peut pas encore s'appliquer : document verrouillé, ou, pour une modification, révision déjà ouverte (D-26). Elle s'applique d'elle-même dès que plus rien ne la retient, ou se greffe sur la révision ouverte. |
| `implemented` | Appliquée | Codex a appliqué la décision : révision ouverte (ou révision déjà ouverte sur laquelle la modification a été greffée), rattachée par `revision_id` ; ou document passé obsolète (retrait). |

### Réponses

| Code | Corps |
|---|---|
| **200** | `{"ok":true,"requestId","kind","docId","status":"implemented"\|"rejected","docStatus","revision"}` (`revision` : lettre ouverte par une modification acceptée) |
| **200** | `{"ok":true,"alreadyApplied":true,…}` : la même décision a déjà été appliquée (renvoi du webhook sans effet) |
| **202** | `{"ok":true,"pending":true,"reason","requestId","kind","docId","status":"accepted","state","legalHold","revision"}` : acceptation enregistrée, qui ne peut pas encore s'appliquer. `reason` dit ce qui la retient d'abord : `locked`, le document est verrouillé (`state` et `legalHold` disent comment ; elle s'applique à la levée du verrou), ou `revision_open`, une révision est déjà ouverte (D-26). `revision` donne l'indice de la révision ouverte que la modification attend aussi (`null` pour un retrait, ou sans révision ouverte) : avec `reason` `locked`, elle attendra encore cette révision après la levée du verrou. Un renvoi de la même acceptation reçoit la même réponse, établie sur l'état du moment, avec `"alreadyRecorded":true`, sans effet. Une fois la décision appliquée ou greffée, le renvoi reçoit 200 `alreadyApplied`. |
| **400** | `invalid_json`, `{"error":"invalid","field":"…"}`, `{"error":"unknown_user","field":"modifierId"}` (utilisateur inconnu ou compte système, quelle que soit la décision), `{"error":"modifier_not_allowed","field":"modifierId","docId"}` (le modificateur désigné ne peut pas rédiger le document : pas de droit Déposer avec son rôle, ou pas d'accès au document ; rien n'est enregistré) |
| **401** / **503** | jeton absent ou faux, signature absente, fausse, hors fenêtre ou déjà reçue (`reason`, voir « Authentification ») / webhook désactivé |
| **404** | `{"error":"not_found"}` : demande inconnue de Codex |
| **413** | `{"error":"too_large"}` : corps de plus de 64 Kio, refusé avant toute vérification de la signature (`Content-Length` ou lecture coupée) |
| **409** | `already_decided` (décision contraire déjà appliquée ou enregistrée ; `status` donne l'état de la demande). Une révision déjà ouverte ne donne plus de 409 (`revision_in_progress` a disparu) : 202 `revision_open`. |
| **429** | `{"error":"rate_limited","retryAfter"}` : trop de requêtes depuis cette adresse, ou trop de jetons refusés (même règle que l'import) ; la décision n'est pas lue, Vigie la renvoie après `Retry-After` |
| **500** | `{"error":"internal","requestId":"…"}` : erreur interne ; rien n'est enregistré, Vigie renvoie la décision plus tard. Ici `requestId` n'est pas la référence de la demande : c'est l'identifiant de la requête HTTP (le même que l'en-tête `X-Request-Id`), qui retrouve la cause dans le journal technique de Codex |

### Exemples

```bash
export VIGIE_WEBHOOK_TOKEN=…

# ECO accepté : ouverture de la révision suivante attribuée à jwagner
curl -s -X POST http://localhost:3100/api/integrations/vigie \
  -H "Authorization: Bearer $VIGIE_WEBHOOK_TOKEN" -H 'Content-Type: application/json' \
  -d '{"requestId":"ECR-2026-001","accepted":true,"ecoRef":"ECO-2026-010","modifierId":"jwagner"}'
# → 200 {"ok":true,"requestId":"ECR-2026-001","kind":"modification","docId":"PRO-QUA-0001","status":"implemented","docStatus":"in_force","revision":"F"}

# Sur une base neuve : modificateur sans droit de dépôt (jholt, auditeur) → refus, la demande reste « Transmise à Vigie »
curl -s -X POST http://localhost:3100/api/integrations/vigie \
  -H "Authorization: Bearer $VIGIE_WEBHOOK_TOKEN" -H 'Content-Type: application/json' \
  -d '{"requestId":"ECR-2026-001","accepted":true,"ecoRef":"ECO-2026-010","modifierId":"jholt"}'
# → 400 {"error":"modifier_not_allowed","field":"modifierId","docId":"PRO-QUA-0001"}

# Demande de retrait refusée
curl -s -X POST http://localhost:3100/api/integrations/vigie \
  -H "Authorization: Bearer $VIGIE_WEBHOOK_TOKEN" -H 'Content-Type: application/json' \
  -d '{"requestId":"ECR-2026-003","accepted":false,"note":"Le modèle reste utilisé hors Keystone"}'

# Variante sur une base neuve : PRO-QUA-0001 mis sous gel juridique (écran Archivage) avant l'acceptation d'ECR-2026-001.
# La décision est enregistrée ; la révision F s'ouvre pour jwagner à la levée du gel.
curl -s -X POST http://localhost:3100/api/integrations/vigie \
  -H "Authorization: Bearer $VIGIE_WEBHOOK_TOKEN" -H 'Content-Type: application/json' \
  -d '{"requestId":"ECR-2026-001","accepted":true,"ecoRef":"ECO-2026-010","modifierId":"jwagner"}'
# → 202 {"ok":true,"pending":true,"reason":"locked","requestId":"ECR-2026-001","kind":"modification","docId":"PRO-QUA-0001","status":"accepted","state":"active","legalHold":true,"revision":null}
# Le même envoi, rejoué avant la levée du gel : même réponse, avec "alreadyRecorded":true, sans effet.
```

---

## Routes de la fiche document (navigateur)

Ces routes ne sont pas des points d'intégration : elles servent l'écran de la fiche, sous la session simulée de
l'utilisateur (cookie), avec les droits de lecture de `src/lib/access.ts`. Elles sont décrites ici parce qu'elles
répondent en dehors des pages.

### `GET /api/documents/{id}/candidates?for=link|replacement[&rel=…]&q=…` — documents proposés par les dialogues

Point 47 de `docs/reste-a-faire.md` (25 novembre 2026, `docCandidates` de `src/lib/queries.ts`) : la fiche ne transmet
plus à ses dialogues la liste de tous les documents lisibles ; « Demander l'obsolescence » (`for=replacement`) et
« Ajouter un lien » (`for=link`, `rel` = `see_also`, `replaces` ou `replaced_by`) cherchent pendant la saisie.

- **Droits** : un document illisible donne **404**, comme la route fichier. Mêmes documents qu'avant :
  remplacement = documents actifs lisibles, autres que celui-ci ; lien = documents lisibles sur lesquels l'utilisateur a
  les droits de lien (droit Modifier, tous pour qui voit tout, sinon les siens), pas encore liés à celui-ci, et pour
  `replaces` les documents retirés, pour `replaced_by` les actifs. Les Server Actions revérifient tout.
- **Réponse 200** (`Cache-Control: private, no-store`) : `{ "options": [{ "key", "label", "withdrawn", "active" }],
  "more": false }`, les 20 premiers par identifiant dont l'identifiant ou le titre contient `q` (replié comme la
  recherche, `codex_fold`) ; `more` : il y en a d'autres, à préciser. **429** au-delà de `CODEX_RATE_LOOKUPS` (300 par
  minute et par utilisateur).

### `GET /api/documents/{id}/compare?a={version}&b={version}` — comparer le contenu de deux versions

Point 14 de `docs/reste-a-faire.md` (`src/lib/compare.ts`). `a` et `b` sont des identifiants de versions de travail
du document (ceux de `?v=` de la route fichier) ; `a` est la version choisie, `b` la version courante.

- **Droits** : ceux de la route fichier (D-14). Un document illisible, une version d'un autre document, ou une version
  que l'utilisateur ne voit pas (hors du cercle de rédaction : tout sauf le fichier final de la révision en vigueur)
  donnent **404**, sans rien lire ni journaliser.
- **Réponse 200** (`application/json`, `Cache-Control: private, no-store`) :

```json
{
  "a": { "id": 166, "label": "A.4", "lines": 4, "truncated": false, "failure": null },
  "b": { "id": 167, "label": "A.5", "lines": 5, "truncated": false, "failure": null },
  "sameFile": false,
  "diff": {
    "kind": "diff", "added": 2, "removed": 1, "truncated": false, "trailing": 0,
    "hunks": [{ "skipped": 0, "lines": [
      { "op": " ", "text": "Contrat de prestation", "a": 1, "b": 1 },
      { "op": "-", "text": "Article 2 : durée de 12 mois", "a": 3, "b": null },
      { "op": "+", "text": "Article 2 : durée de 24 mois", "a": null, "b": 3 }
    ] }]
  }
}
```

  - `failure` dit pourquoi le texte d'une version n'a pas pu être lu : `unsupported` (format), `too_large`
    (`CODEX_COMPARE_MAX_MB`), `timeout` (15 s), `unreadable`, `encrypted`, `empty` (pas de texte, PDF numérisé),
    `no_file`, `unavailable` (absent du stockage), `altered` (empreinte différente de celle du dépôt). `diff` est alors
    `null`.
  - `diff.kind` : `same` (avec `lines`), `diff`, ou `too_different` (plus de 3 000 lignes ajoutées ou supprimées).
    `skipped` : lignes identiques non montrées avant un bloc ; `trailing` : après le dernier ; `truncated` : affichage
    coupé à 2 000 lignes. `truncated` d'un côté : texte coupé à 20 000 lignes ou 2 millions de caractères.
- **503** avec `Retry-After: 5` quand trois comparaisons tournent déjà dans le processus ; **429** au-delà de
  `CODEX_RATE_COMPARE` (30 par minute et par utilisateur).
- **Journal** : chaque version comparée est une consultation (`view`, « B.2 · Comparaison »), regroupée comme les
  autres consultations (une par personne, version et période de 30 minutes).

### `GET /api/documents/{id}/file?v={version}&preview=pdf` — aperçu PDF d'un fichier Office

Point 15 (`src/lib/office-preview.ts`). Mêmes droits, limite (`CODEX_RATE_FILES`), validateurs (ETag, 304) et plages
que le fichier lui-même ; `download` est ignoré. Pour un fichier Word, Excel, PowerPoint ou OpenDocument, le rendu PDF
(`{ID}_{version}_APERCU.pdf`, `inline`), fait à la première demande quand un outil de conversion est configuré
(`docs/exploitation.md` §6), puis gardé. Sans outil, ou si la conversion a échoué, un PDF d'une page qui le dit et
renvoie au téléchargement (`no-store`). **404** pour un autre format ou une autre valeur de `preview`. `HEAD` ne lance
jamais de conversion. Une consultation est journalisée comme pour le fichier (« A · DOCX → PDF »).

