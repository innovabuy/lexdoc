# DOC-FIX-1 — Correction des bloquants documentaires (recette GO-LIVE-7, phases 4 et 5)

Date : 2026-12-04. Périmètre validé par Jeff (décisions D1-bis, D2 à D5).

## Bloquants corrigés

| # | Défaut | Correctif |
|---|---|---|
| B1 | Heure / dates imprimées en heure UTC du serveur (depuis `2230262`) | `legal-format.js` : tout passe par `partsParis()` (`Intl.DateTimeFormat`, `timeZone: 'Europe/Paris'`), indépendant de la variable `TZ` du processus. `date`, `date_jour_long` (accents, « 1er »), `date_annee`, `date_naissance`, `date_ouverture`, `date_audience`, `date_echeance`, date et heure d'audience en lettres. |
| D1-bis | Heure d'audience jamais saisie ; date du formulaire de génération imprimée en ISO brut et jamais reportée sur le dossier | `folder.dateAudience` = **seule source de vérité**. Saisie date + heure (heure de Paris) dans le formulaire de génération, la fiche du dossier et le wizard. Les 3 balises (`date_audience`, `date_audience_lettres`, `heure_audience`) sont dérivées d'un seul instant (`applyAudienceFields`). Date connue sans heure + modèle qui imprime l'heure → redemandée. Toute modification (génération, génération forcée, fiche) → événement de chronologie `audience_modifiee` (ancienne valeur, nouvelle valeur, utilisateur, date, origine). |
| B2a | Adresse de la partie adverse sans code postal ni ville (depuis `2230262`) | `formatAdresse()` : rue (+ complément), puis « CP Ville », sans doublon. Appliqué à la partie adverse, au postulant et au client (fin du « 45000, Orléans »). |
| B2b | Code postal et ville perdus à la création du dossier ; aucun écran pour les saisir | Wizard : persistance de `postalCode` / `city`. Champs CP et ville ajoutés au wizard et à la fiche des personnes (`FolderPersons`). |
| B3 | Nationalité « FranÃ§aise » | Cause : le runtime Prisma 5.8 décode le schéma par `atob()` (Latin-1) → un `@default("Française")` littéral est inséré double-encodé. Correctif à la source : `@default("Française")` (échappement ASCII), garde-fou de test sur `schema.prisma`. Aucune migration (`prisma migrate diff` : « No difference detected »). |
| B4 | `/templates/generate` → 500 pour les modèles absents de MinIO (TDZ `objectKey`, depuis `9bf48ce`) | Helper commun `loadTemplateSource()` (`services/template-source.js`) pour `/generate` et `/force` ; fallback local conservé, log « [TEMPLATE P0] » conservé. |
| D5 | Juridiction, N° RG et chambre modifiés depuis la fiche du dossier mais jamais enregistrés | Ajoutés **un par un** à la liste blanche de `folder.controller.update` (aucun spread du corps) ; scoping `tenantId` inchangé. |

## Règles documentées

- **Date sans heure** : une valeur stockée à exactement `00:00:00.000 UTC` est une date saisie sans heure. On n'en imprime pas d'heure. Une audience réellement fixée à 01:00 (hiver) ou 02:00 (été) heure de Paris serait imprimée sans heure — cas jugé impossible en pratique.
- **Changement d'heure** : heure inexistante (ex. 02:30 le 28/03/2027) → refus 400 explicite, jamais de déplacement silencieux ; heure ambiguë (ex. 02:30 le 31/10/2027) → première occurrence (heure d'été, UTC+2), imprimée « deux heures trente ».
- **`date_audience` en jj/mm/aaaa** : format TRANSITOIRE ; passage en toutes lettres prévu en DOC-FIX-3.
- **B3 / schéma Prisma** : tant que Prisma reste en 5.8, aucun `@default("…")` littéral non ASCII ; utiliser `\uXXXX`.

## Écart par rapport à la décision D4 — VALIDÉ par Jeff le 2026-12-04

D4 prévoyait `@default(dbgenerated("'Française'::text"))`. Avec cette forme, `prisma migrate diff` n'est **pas** vide
(il propose `ALTER TABLE "clients" ALTER COLUMN "nationalite" SET DEFAULT 'Française'::text`, sans effet réel mais qui
apparaîtrait dans toute future migration). L'échappement `ç` corrige la même cause, à la source, avec un diff vide.

## Dette (hors périmètre)

- Fuseau horaire dans `pdf.service.js` (exports PDF) et `document-generator.service.js` (builder) : `toLocaleDateString` / `getDate` sans `timeZone`.
- Absence de base `lexdoc_test` : les tests touchant la base sont simulés (Prisma mocké) et complétés par des contrôles réels scriptés sur le tenant RECETTE.
- Dates `additionalData` hors audience (devis, facture, mise en demeure) toujours imprimées en ISO brut (recette C1).
- Montée de version Prisma (5.8 → 5.22) non faite.
- 16 tests front en échec AVANT ce lot (Layout, Folders, Login : tests de cartes obsolètes + environnement jsdom/undici), inchangés par DOC-FIX-1 : à traiter dans un lot dédié.

## Étape C — données et contrôles (2026-12-04)

- Dump préalable : `/opt/backups/lexdoc/pre-docfix1-C_20261204_122952.dump` (363 221 o, 600, sha256 `d64c5160…b3b3f2`).
- B3 : 7 lignes `clients.nationalite` corrigées (5 Pragma Vox + 2 RECETTE), UPDATE ciblé sur la valeur double-encodée
  exacte, garde-fou « ≠ 7 lignes → exception → ROLLBACK ». Octets après : `4672616ec3a761697365`. CSV « avant » conservé
  hors dépôt (600). Recontrôle : 0 ligne contenant « Ã » dans les 351 colonnes texte et les 24 colonnes json/tableaux.
- B2b, Pragma Vox : AUCUNE donnée modifiée. Les 10 parties sans ville seront complétées par le cabinet via les nouveaux
  champs (6 d'entre elles ont déjà CP + ville dans l'adresse libre et sont correctement imprimées par `formatAdresse`).
- Non-régression documentaire : régénération des 10 documents RECETTE et comparaison paragraphe par paragraphe avec la
  recette `20261204_112016` : seuls changent l'heure et la date d'audience (B1), l'adresse adverse (B2, après saisie du
  CP/ville des 3 parties RECETTE par la route de l'écran « Parties »), le « 45000 Orléans » client (B2a), la nationalité
  (B3) ; les 4 modèles génériques sortent par `/generate` (B4). Structure en-têtes/pieds/médias identique.
  Deux autres écarts viennent des DONNÉES RECETTE réécrites par `/generate/force` lors de la recette 4.1, pas du code :
  voir dette ci-dessous.
- `recette-B.js` (5 dossiers réels, en mémoire) : 0 balise non remplacée, 0 undefined/null/NaN/« € € » ; mêmes alertes
  « sur-représenté » (faux positifs) qu'en phase 4.

## Dette révélée par l'étape C (pré-existante, hors périmètre)

- `/templates/generate/force` réécrit la fiche client avec les champs saisis au formulaire (`clientUpdates`) :
  - `client.date_naissance` est converti par `new Date(value)` : une saisie « 12/05/1978 » (jj/mm/aaaa, API) est
    lue au format américain et enregistrée le **5 décembre** 1978. Le formulaire web envoie « AAAA-MM-JJ » (champ date),
    non concerné ; un appel API au format français l'est.
  - `client.nom` écrase `lastName` même pour un client personne morale.
