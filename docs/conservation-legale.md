# Conservation légale des documents de Codex

Inventaire demandé par le propriétaire le 30 novembre 2026 (réponse à DPE-1, page « Suivi Atrium ») : « Fais un
inventaire des documents et applique la durée de conservation légale pour chacun d'entre eux. »

**Statut** : inventaire de l'assistant, **à faire relire par le juriste** (et par le DPO pour le dossier du personnel).
Aucune référence n'a été inventée : quand le texte n'était pas certain, la ligne est marquée « à confirmer par le
juriste » et la valeur en place est gardée. Rien ne raccourcit une durée existante.

## Méthode

- **Périmètre** : les 70 types du registre (`src/db/registry.ts`) et les 11 catégories du dossier du personnel déposées
  par Cursus (`src/lib/records.ts`).
- **Trois natures de fondement** :
  - **obligation légale** : un texte impose de conserver la pièce pendant une durée (C. com. L123-22 pour les pièces
    comptables, C. trav. L4121-3-1 pour le DUERP, dossier technique des machines et des équipements sous pression…) ;
  - **prescription (preuve)** : aucun texte n'impose de conserver, mais la pièce sert de preuve tant qu'une action est
    possible (prescription commerciale de 5 ans, garantie décennale, responsabilité du fait des produits…) ;
  - **aucune durée légale** : la durée vient d'une norme (ISO), d'un contrat ou de l'usage de l'entreprise.
- **Application** : la règle de Codex (durée, déclencheur, sort final) n'est jamais plus courte que l'obligation légale.
  Le fondement est écrit en tête du texte « Fondement » de chaque type (`retention.basis`), appliqué à une base existante
  par `npm run registry:apply` (ce qui a été réglé dans l'Administration est conservé ; aucun code n'est renommé ni
  supprimé). Les documents gardent leur classe tant qu'un gestionnaire ne l'applique pas depuis l'Administration
  (règle de `registry:apply`, note `retention_docs`).
- **Une seule valeur change** : `MNT` (Maintenance & Actifs) passe de « fin de vie de l'équipement, sans durée » à
  « fin de vie de l'équipement + 5 ans » : le dernier rapport de vérification réglementaire est ainsi gardé 5 ans
  (C. trav. D4711-3). Toutes les autres règles en place respectent déjà le minimum légal.

## Synthèse

| Nature | Types | Dont « à confirmer par le juriste » |
| --- | --- | --- |
| Obligation légale (durée sourcée) | 27 | 3 (`DPE`, `DTF`, `MAN`) |
| Prescription (preuve) | 21 | 2 (`RHF`, `RFQ`) |
| Aucune durée légale (norme, contrat, usage) | 22 | 4 (`GOV`, `AUT`, `PER`, `HSE`) |
| **Total** | **70** | **9** |

Catégories du dossier du personnel : 2 avec une durée légale sourcée (justificatifs de note de frais : C. com. L123-22),
9 sans durée légale propre, toutes à confirmer par le juriste et le DPO (les durées en place sont gardées).

## Types du registre

Colonnes : nature du fondement ; durée légale (ou de prescription) ; point de départ ; texte ; règle appliquée par Codex
(durée après le déclencheur, puis sort final) ; statut ; remarque.

| Code | Type | Nature | Durée légale | Point de départ | Texte | Règle de Codex | Statut | Remarque |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| POL | Politique | aucune durée légale | aucune | — | — | 10 ans après remplacement / retrait · archives historiques | sourcé | Exigence ISO 9001 §7.5.3 (informations documentées), durée fixée par l’entreprise. |
| PRO | Procédure | aucune durée légale | aucune | — | — | 3 ans après remplacement / retrait · revue | sourcé | ISO 9001 §7.5.3 ; durée fixée par l’entreprise. |
| GOV | Enregistrement de gouvernance | aucune durée légale | aucune durée fixée par le texte | — | C. com. R225-22 (registre des PV du conseil), R225-106 (registre des PV d’assemblée) | permanent | à confirmer par le juriste | Les registres sont tenus pendant la vie de la société ; le texte ne fixe pas de durée. Conservation permanente gardée. |
| MIN | Compte rendu de réunion | prescription (preuve) | 5 ans (prescription) | date du document | C. com. L110-4 | 5 ans après création · détruire | sourcé | Pas d’obligation de conservation ; preuve pendant la prescription commerciale. |
| FRM | Formulaire / modèle | aucune durée légale | aucune | — | — | 3 ans après remplacement / retrait · détruire | sourcé | Les formulaires remplis relèvent du type de l’enregistrement (REC…). |
| AUD | Rapport d’audit interne | aucune durée légale | aucune | — | — | 10 ans après création · détruire | sourcé | ISO 9001 §9.2.2 ; durée fixée par l’entreprise ou l’organisme certificateur. |
| NCR | Rapport de non-conformité | prescription (preuve) | 10 ans (prescription) | mise en circulation du produit | C. civ. 1245-15 | 10 ans après création · détruire | sourcé | Responsabilité du fait des produits défectueux : action éteinte 10 ans après la mise en circulation. |
| REC | Enregistrement qualité | prescription (preuve) | 10 ans (prescription) | mise en circulation ou réception | C. civ. 1245-15 ; C. civ. 1792-4-1 | 10 ans après création · détruire | sourcé | Pas d’obligation propre ; preuve de conformité pendant les prescriptions. |
| RSQ | Sécurité & Risques | obligation légale | 40 ans (DUERP et ses versions) | chaque version | C. trav. L4121-3-1 | 40 ans après création · détruire | sourcé | Les 40 ans visent le DUERP ; incidents, CAPA, HazOp suivent la même règle par usage. |
| MOP | Maîtrise opérationnelle | aucune durée légale | aucune | — | — | 5 ans après remplacement / retrait · détruire | sourcé | ISO 9001 §8.5.1. |
| MNT | Maintenance & Actifs | obligation légale | 5 ans au moins (vérifications réglementaires) | date du rapport de vérification | C. trav. D4711-3 | 5 ans après fin de vie de l’équipement · revue | sourcé | Règle portée à « fin de vie de l’équipement + 5 ans » : le dernier rapport reste 5 ans après la mise au rebut. |
| RHF | RH & Formation | prescription (preuve) | 5 ans (prescription) | départ du salarié | C. civ. 2224 ; C. trav. L1134-5 | 5 ans après départ du salarié · détruire | à confirmer par le juriste | Le registre unique du personnel (C. trav. R1221-26, 5 ans après le départ) n’est pas un document de Codex ; fiches de poste, matrices et supports : durée de preuve. |
| DPE | Dossier du personnel — enregistrement | obligation légale | par catégorie (tableau ci-dessous) | par catégorie | par catégorie | 5 ans après départ du salarié · détruire | à confirmer par le juriste | Durée de chaque catégorie fixée par src/lib/records.ts. |
| FIN | Finance & Administration | obligation légale | 10 ans | clôture de l’exercice | C. com. L123-22 ; LPF L102 B (6 ans) | 10 ans après clôture de l’exercice · détruire | sourcé | Le texte ne fixe pas le point de départ : la clôture de l’exercice est l’usage. |
| SSI | IT & Sécurité de l’information | aucune durée légale | aucune | — | — | 3 ans après remplacement / retrait · détruire | sourcé | ISO/IEC 27001 §7.5. |
| REG | Réglementation | aucune durée légale | aucune | — | — | 10 ans après remplacement / retrait · détruire | sourcé | Texte public : copie de preuve du référentiel applicable. |
| AUT | Permis / Certification | aucune durée légale | aucune durée fixée | — | — | 10 ans après échéance · revue | à confirmer par le juriste | Un arrêté d’autorisation ou un permis se garde tant que l’activité ou l’ouvrage existe ; ICPE et urbanisme : à confirmer. |
| NRM | Norme / Référentiel | aucune durée légale | aucune | — | — | 10 ans après remplacement / retrait · détruire | sourcé | Norme : preuve du référentiel applicable lors de la conception. |
| CTR | Contrat / avenant | prescription (preuve) | 5 ans (prescription) ; 10 ans pour une pièce justificative comptable | fin du contrat | C. com. L110-4 ; C. com. L123-22 ; C. civ. 1792-4-3 | 10 ans après fin du contrat · revue | sourcé | Pas d’obligation propre aux contrats entre professionnels. |
| JUR | Acte juridique | prescription (preuve) | 5 ans (prescription) | date de l’acte | C. com. L110-4 ; C. civ. 2224 | 10 ans après création · revue | sourcé |  |
| DTF | Documentation technique | obligation légale | 10 ans pour une fiche de données de sécurité | dernière utilisation de la substance | Règl. (CE) 1907/2006 (REACH) art. 36 | sans durée après fin de vie de l’équipement · revue | à confirmer par le juriste | Les autres pièces (datasheets, manuels) n’ont pas de durée légale. Fin de vie de l’équipement gardée : un sous-type FDS à part serait plus juste. |
| DQF | Documentation qualité | prescription (preuve) | 10 ans (prescription) | mise en circulation ou réception | C. civ. 1245-15 ; C. civ. 1792-4-1 | 10 ans après fin du projet · revue | sourcé |  |
| CER | Certificat matière | obligation légale | 10 ans (documentation technique) | mise sur le marché de l’équipement | Dir. 2014/68/UE art. 6 §3 | 10 ans après fin du projet · revue | sourcé | Équipements sous pression ; ailleurs, durée de preuve. |
| COC | Certificat de conformité | obligation légale | 10 ans | mise sur le marché (dernière unité) | Dir. 2006/42/CE ann. VII ; Dir. 2014/68/UE art. 6 §3 | 10 ans après fin du projet · revue | sourcé | Puis Règl. (UE) 2023/1230 (machines) à partir du 20 janvier 2027 : 10 ans également. |
| LET | Courrier / correspondance | prescription (preuve) | 5 ans (prescription) | date du courrier | C. com. L110-4 | 5 ans après création · détruire | sourcé |  |
| COM | Échange commercial | obligation légale | 10 ans (factures, commandes, bons de livraison) | clôture de l’exercice | C. com. L123-22 ; LPF L102 B (6 ans) | 10 ans après clôture de l’exercice · détruire | sourcé | RFQ et offres non retenues : durée de preuve. |
| EVA | Rapport externe | aucune durée légale | aucune | — | — | 10 ans après création · revue | sourcé | Rapport de tiers : durée d’usage. |
| DEF | Définition du projet | prescription (preuve) | 10 ans (prescription) | réception | C. civ. 1792-4-3 ; C. com. L110-4 | 10 ans après fin du projet · revue | sourcé |  |
| PIL | Pilotage & Décisions | prescription (preuve) | 10 ans (prescription) | réception | C. civ. 1792-4-3 ; C. com. L110-4 | 10 ans après fin du projet · revue | sourcé |  |
| PLN | Planning & Coûts | prescription (preuve) | 10 ans (prescription) ; 10 ans pour les pièces de coûts | réception / clôture de l’exercice | C. civ. 1792-4-3 ; C. com. L123-22 | 10 ans après fin du projet · revue | sourcé |  |
| AVT | Reporting d’avancement | prescription (preuve) | 5 ans (prescription) | clôture du projet | C. com. L110-4 | 5 ans après fin du projet · détruire | sourcé |  |
| EXG | Exigences | obligation légale | 10 ans (dossier technique de la machine) | fabrication de la dernière unité | Dir. 2006/42/CE ann. VII | sans durée après fin de vie de l’équipement · revue | sourcé | Quand Codex garde le dossier technique d’une machine fabriquée par le groupe ; sinon décennale (C. civ. 1792-4-1). Fin de vie de l’installation gardée (plus longue). |
| FDS | Spécification fonctionnelle | obligation légale | 10 ans (dossier technique de la machine) | fabrication de la dernière unité | Dir. 2006/42/CE ann. VII | sans durée après fin de vie de l’équipement · revue | sourcé | Idem EXG. |
| HMI | Spécification IHM | obligation légale | 10 ans (dossier technique de la machine) | fabrication de la dernière unité | Dir. 2006/42/CE ann. VII | sans durée après fin de vie de l’équipement · revue | sourcé | Idem EXG. |
| VAR | Table de variables automate | obligation légale | 10 ans (dossier technique de la machine) | fabrication de la dernière unité | Dir. 2006/42/CE ann. VII | sans durée après fin de vie de l’équipement · revue | sourcé | Idem EXG. |
| LDC | Livrables de conception | obligation légale | 10 ans (dossier technique de la machine) | fabrication de la dernière unité | Dir. 2006/42/CE ann. VII | sans durée après fin de vie de l’équipement · revue | sourcé | Plans et notes de calcul. Idem EXG. |
| PID | P&ID (schéma de tuyauterie et d’instrumentation) | obligation légale | 10 ans (dossier technique de la machine) | fabrication de la dernière unité | Dir. 2006/42/CE ann. VII | sans durée après fin de vie de l’équipement · revue | sourcé | Idem EXG. |
| PFD | Schéma de procédé (PFD) | obligation légale | 10 ans (dossier technique de la machine) | fabrication de la dernière unité | Dir. 2006/42/CE ann. VII | sans durée après fin de vie de l’équipement · revue | sourcé | Idem EXG. |
| SCH | Schémas électriques | obligation légale | 10 ans (dossier technique de la machine) | fabrication de la dernière unité | Dir. 2006/42/CE ann. VII | sans durée après fin de vie de l’équipement · revue | sourcé | Idem EXG. |
| GA | Plan d’ensemble | obligation légale | 10 ans (dossier technique de la machine) | fabrication de la dernière unité | Dir. 2006/42/CE ann. VII | sans durée après fin de vie de l’équipement · revue | sourcé | Idem EXG. |
| LST | Liste technique | obligation légale | 10 ans (dossier technique de la machine) | fabrication de la dernière unité | Dir. 2006/42/CE ann. VII | sans durée après fin de vie de l’équipement · revue | sourcé | Idem EXG. |
| BOM | Nomenclature | obligation légale | 10 ans (dossier technique de la machine) | fabrication de la dernière unité | Dir. 2006/42/CE ann. VII | sans durée après fin de vie de l’équipement · revue | sourcé | Idem EXG. |
| CSL | Consultation | prescription (preuve) | 5 ans (prescription) | clôture du projet | C. com. L110-4 | 5 ans après fin du projet · détruire | sourcé |  |
| RFQ | Demande de prix / devis fournisseur | prescription (preuve) | 5 ans (prescription) ; le devis retenu suit la commande (10 ans) | date du devis | C. com. L110-4 ; C. com. L123-22 | 3 ans après création · détruire | à confirmer par le juriste | La règle actuelle (3 ans) est plus courte que la prescription : à confirmer (un devis non retenu ne fonde pas d’action en pratique). |
| PO | Commande d’achat | obligation légale | 10 ans | clôture de l’exercice | C. com. L123-22 | 10 ans après clôture de l’exercice · détruire | sourcé |  |
| ADC | Administration contractuelle | prescription (preuve) | 5 ans (prescription) ; 10 ans pour une pièce justificative comptable | fin du contrat | C. com. L110-4 ; C. com. L123-22 | 10 ans après fin du contrat · revue | sourcé |  |
| EXE | Exécution terrain | prescription (preuve) | 10 ans (prescription) | réception | C. civ. 1792-4-1 | 10 ans après fin du projet · revue | sourcé |  |
| MES | Essais & Mise en service | obligation légale | 10 ans (dossier technique de la machine) | fabrication de la dernière unité | Dir. 2006/42/CE ann. VII | 10 ans après fin du projet · revue | sourcé | Plans d’essai et procédures font partie du dossier technique ; sinon décennale. |
| RPT | Rapport d’essai et de contrôle | obligation légale | 10 ans (dossier technique de la machine) | fabrication de la dernière unité | Dir. 2006/42/CE ann. VII | 10 ans après fin du projet · revue | sourcé | Rapports d’essai ; sinon décennale (C. civ. 1792-4-1). |
| PER | Permis de travail | aucune durée légale | aucune | — | — | 5 ans après fin du projet · détruire | à confirmer par le juriste | Aucune durée légale pour un permis de travail une fois les travaux finis. |
| HSE | Plan HSE | aucune durée légale | aucune après les travaux | — | C. trav. R4512-6 s. (plan de prévention) | 5 ans après fin du projet · détruire | à confirmer par le juriste | Le plan est tenu à disposition pendant les travaux ; aucune durée après : usage 5 ans. |
| PHO | Photos de chantier | aucune durée légale | aucune | — | — | 5 ans après fin du projet · détruire | sourcé | Preuve d’exécution, durée de prescription (C. civ. 2224). |
| VIS | Rapport de visite | prescription (preuve) | 5 ans (prescription) | date du rapport | C. com. L110-4 | 5 ans après création · détruire | sourcé |  |
| REM | Remise / Handover | prescription (preuve) | 10 ans (prescription) | réception | C. civ. 1792-4-1 ; C. civ. 1792-6 | 10 ans après fin du projet · revue | sourcé |  |
| PV | Procès-verbal de réception (PV) | prescription (preuve) | 10 ans (prescription) | réception (date du PV) | C. civ. 1792-4-1 | 10 ans après création · revue | sourcé | Point de départ de la décennale. |
| MAN | Manuel / dossier as-built | obligation légale | durée de vie de l’ouvrage (DIUO) ; 10 ans pour la notice d’une machine | réception / fabrication | C. trav. R4532-95 s. (DIUO) ; Dir. 2006/42/CE ann. VII | sans durée après fin de vie de l’équipement · revue | à confirmer par le juriste | Le DOE n’a pas de durée légale. |
| CLO | Clôture | aucune durée légale | aucune | — | — | 10 ans après fin du projet · archives historiques | sourcé | Mémoire du projet, versement aux archives historiques. |
| PRP | Proposition & Autorisation | obligation légale | 6 ans pour les justificatifs du crédit d’impôt recherche | dernière opération | LPF L102 B | 10 ans après fin du projet · revue | sourcé | Conventions de financement : durée contractuelle (Horizon Europe : 5 ans après le solde). |
| PGM | Pilotage du programme | aucune durée légale | aucune | — | — | 10 ans après fin du projet · archives historiques | sourcé |  |
| BIB | Revue bibliographique | obligation légale | 6 ans (justificatifs CIR) | dernière opération | LPF L102 B | 6 ans après fin du projet · détruire | sourcé |  |
| ANT | Antériorité & Benchmark | obligation légale | 6 ans (justificatifs CIR) | dernière opération | LPF L102 B | 10 ans après fin du projet · revue | sourcé | Usage 10 ans gardé (appui aux dépôts de brevet). |
| PRT | Protocoles | aucune durée légale | aucune | — | — | 15 ans après fin du projet · revue | sourcé | Intégrité scientifique : usage 10 à 15 ans. |
| PGD | Planification des données | aucune durée légale | aucune | — | — | 15 ans après fin du projet · revue | sourcé | Idem PRT. |
| DBR | Preuves brutes | aucune durée légale | aucune | — | — | 15 ans après fin du projet · revue | sourcé | Preuve d’antériorité (CPI L613-7) : usage. |
| DPR | Données préparées | aucune durée légale | aucune | — | — | 10 ans après fin du projet · revue | sourcé |  |
| ANA | Analyse quantitative | obligation légale | 6 ans (justificatifs CIR) | dernière opération | LPF L102 B | 10 ans après fin du projet · revue | sourcé | Usage 10 ans gardé. |
| SIM | Simulation & Modélisation | aucune durée légale | aucune | — | — | 10 ans après fin du projet · revue | sourcé |  |
| PIC | Protection intellectuelle | prescription (preuve) | 5 ans après la fin de la protection (prescription de la contrefaçon) | fin de validité du titre | CPI L611-2 (20 ans) ; CPI L615-8 (5 ans) | 5 ans après échéance · revue | sourcé |  |
| PUB | Publication | aucune durée légale | aucune | — | — | permanent | sourcé | Patrimoine scientifique, conservation permanente. |
| COL | Collaboration | prescription (preuve) | 5 ans (prescription) | fin de l’accord | C. com. L110-4 | 10 ans après fin du contrat · revue | sourcé | Horizon Europe : 5 ans après le solde (contrat). |

## Dossier du personnel (type `DPE`, catégories déposées par Cursus)

La durée de chaque catégorie est celle de `src/lib/records.ts` (`RECORD_CATEGORIES`, champ `basis` pour son
fondement). Les justificatifs de note de frais et les pièces OPCO se gardent jusqu'à la date que Cursus calcule
(`expiresAt`), qui vaut 10 ans (C. com. L123-22) ; le texte compte d'ordinaire ces 10 ans depuis la clôture de
l'exercice : **à vérifier avec Cursus** que sa date n'est pas antérieure.

| Catégorie | Libellé | Règle de Codex | Statut | Fondement |
| --- | --- | --- | --- | --- |
| `absence` | Justificatif d’absence | 5 ans après départ du salarié · détruire | à confirmer (juriste, DPO) | Aucune durée légale de conservation ; preuve de la paie et des absences pendant la prescription (C. trav. L3245-1 : 3 ans pour les salaires ; C. civ. 2224). À confirmer par le juriste et le DPO. |
| `identity` | Passeport ou visa | 0 ans après départ du salarié · détruire | à confirmer (juriste, DPO) | Aucune durée propre trouvée ; la copie du titre d’un salarié étranger pourrait suivre le registre unique du personnel (C. trav. R1221-26 : 5 ans après le départ). À confirmer par le juriste et le DPO. |
| `vaccination` | Carnet de vaccination | 5 ans après départ du salarié · détruire | à confirmer (juriste, DPO) | Aucune durée légale de conservation ; donnée de santé, gardée au plus court. À confirmer par le juriste et le DPO. |
| `training_certificate` | Attestation de formation | 5 ans après départ du salarié · détruire | à confirmer (juriste, DPO) | Aucune durée légale de conservation ; preuve des formations et de l’état des lieux à 6 ans (C. trav. L6315-1) pendant la prescription (C. civ. 2224). À confirmer par le juriste et le DPO. |
| `authorisation` | Titre d’habilitation signé | 5 ans après départ du salarié · détruire | à confirmer (juriste, DPO) | Aucune durée légale de conservation (habilitation délivrée par l’employeur, C. trav. R4544-9) ; preuve pendant la prescription (C. civ. 2224). À confirmer par le juriste et le DPO. |
| `travel` | Pièce de dossier de déplacement | 5 ans après départ du salarié · détruire | à confirmer (juriste, DPO) | Aucune durée légale de conservation ; une pièce comptable du déplacement suit les justificatifs de frais (C. com. L123-22). À confirmer par le juriste et le DPO. |
| `expense` | Justificatif de note de frais | 0 ans après échéance · détruire | sourcé | Durée légale : 10 ans (C. com. L123-22, pièce justificative comptable ; LPF L102 B, 6 ans) : date calculée par Cursus (expiresAt, 10 ans après le paiement). |
| `expense_health` | Justificatif de note de frais (accès restreint) | 0 ans après échéance · détruire | sourcé | Durée légale : 10 ans (C. com. L123-22, pièce justificative comptable ; LPF L102 B, 6 ans) : date calculée par Cursus (expiresAt). |
| `personal_vehicle` | Carte grise ou assurance du véhicule personnel | 0 ans après échéance · détruire | à confirmer (juriste, DPO) | Aucune durée légale propre ; justificatif d’indemnités kilométriques, gardé jusqu’à la date calculée par Cursus. À confirmer par le juriste et le DPO. |
| `opco` | Pièce de dossier OPCO | 0 ans après échéance · détruire | à confirmer (juriste, DPO) | Durée légale : 10 ans pour une pièce justificative comptable (C. com. L123-22) : date calculée par Cursus (expiresAt, 10 ans après l’exercice). À confirmer par le juriste pour les pièces non comptables. |
| `interview_report` | Compte rendu d’entretien signé | 5 ans après départ du salarié · détruire | à confirmer (juriste, DPO) | Aucune durée légale de conservation ; preuve des entretiens professionnels et de l’état des lieux à 6 ans (C. trav. L6315-1) pendant la prescription (C. civ. 2224). À confirmer par le juriste et le DPO. |

## Points à faire confirmer par le juriste

1. `GOV` : les registres des procès-verbaux (C. com. R225-22, R225-106) n'ont pas de durée fixée par le texte ;
   conservation permanente gardée.
2. `RHF` : seul le registre unique du personnel a une durée légale (C. trav. R1221-26) ; les documents RH de Codex
   (fiches de poste, matrices, supports, feuilles de présence) suivent la prescription.
3. `DTF` : une fiche de données de sécurité se garde 10 ans après la dernière utilisation de la substance (REACH
   art. 36) ; la règle « fin de vie de l'équipement » peut être plus courte : un sous-type ou un type FDS à part
   serait plus juste.
4. `AUT` : permis, autorisations ICPE et d'urbanisme se gardent tant que l'activité ou l'ouvrage existe ; aucune durée
   chiffrée trouvée.
5. `RFQ` : 3 ans, plus court que la prescription commerciale (5 ans, C. com. L110-4) ; un devis non retenu ne fonde
   pas d'action en pratique, le devis retenu suit la commande (10 ans).
6. `PER`, `HSE` : aucune durée légale une fois les travaux finis ; usage 5 ans gardé.
7. `MAN` : le DIUO (C. trav. R4532-95 et suivants) suit la vie de l'ouvrage ; la référence exacte des articles est à
   vérifier.
8. Dossier du personnel : toutes les catégories sans durée légale propre (à confirmer aussi par le DPO : minimisation
   des données personnelles, RGPD art. 5).
9. Les types dont la règle est « fin de vie » sans durée (`EXG`, `FDS`, `HMI`, `VAR`, `LDC`, `PID`, `PFD`, `SCH`, `GA`,
   `LST`, `BOM`, `DTF`, `MAN`) restent en revue avant destruction : le minimum légal de 10 ans après la fabrication de
   la dernière machine (Dir. 2006/42/CE ann. VII) n'est pas calculé par Codex.

## Suivi

- Décision : `docs/decisions.md`, D-35 (DPE-1, DPE-2).
- Registre : `src/db/registry.ts` (`retention.basis`, `MNT`), catégories : `src/lib/records.ts` (`basis`).
- Contrôle : `tests/unit/legal-retention.test.ts` (chaque type a un fondement qui dit sa nature ; aucune règle sous le
  minimum légal sourcé).
