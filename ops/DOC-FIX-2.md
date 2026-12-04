# DOC-FIX-2 — Plusieurs parties adverses : garde-fous

Date : 2026-12-04. Les rapports détaillés (hors dépôt) sont dans `/root/recette-docs/` :

| Étape | Rapport |
|---|---|
| A (analyse) | `docfix2A_20261204_141817/RAPPORT-DOCFIX2-A.md` |
| B | `docfix2B_20261204_143354/RAPPORT-DOCFIX2-B.md` |
| Correction | `docfix2B_20261204_143354/RAPPORT-DOCFIX2-B-correction.md` |

## Problème

Le moteur n'imprimait que la **première** partie adverse d'un dossier. Les suivantes disparaissaient sans avertissement : sur une assignation, cela donne un acte faux.

En plus, cette « première » partie n'était pas déterminée. Les personnes du dossier n'étaient pas triées, et le champ `ordre` valait 0 partout.

**Impact passé :** aucun document produit sur des données réelles n'est faux.
- Deux dossiers Pragma Vox comptent 2 parties adverses.
- Le dossier réel n'a reçu que des modèles génériques, qui n'impriment aucune partie adverse.
- L'autre est un dossier de test.

## Décisions (Jeff)

| # | Décision |
|---|---|
| D1 | **Mise en demeure** (courrier) : un seul destinataire par lettre. Si le dossier compte plusieurs parties adverses, le choix du destinataire est **obligatoire** dans le formulaire de génération. On génère une lettre par partie adverse, et le titre du document se termine par « – <destinataire> ». |
| D2 | **Assignation**, et toute autre catégorie utilisant `adversaire.*` : **refus explicite** (400, code `MULTI_DEFENDEURS_NON_GERE`) tant que la gestion de plusieurs défendeurs n'est pas livrée. Aucun document n'est généré, et imposer un destinataire ne contourne pas le refus. |
| D3 | **Tri déterministe** des personnes du dossier : `ordre`, puis date de création (puis identifiant), en base et en mémoire. |
| D4 | **Garde-fou cliente (règle positive)** : la « Mise en demeure personne morale » n'est générée **que** si la cliente du dossier est une **société** (type COMPANY). Personne physique, association ou tout type futur → 400, code `CLIENTE_NON_SOCIETE`, **avant** l'ouverture du formulaire. |
| D5 | Les modèles qui ne déclarent aucune variable `adversaire.*` (lettre de mission, modèles génériques) sont inchangés. |

### Retrait du refus « destinataire personne physique »

Une première version refusait la « Mise en demeure personne morale » quand le **destinataire** était une personne physique. Ce refus est **retiré**, que le dossier compte 0, 1 ou plusieurs parties adverses.

Dans le nom du modèle, « personne morale » désigne la **cliente** du cabinet (créancière), pas le destinataire. Côté destinataire, le texte ne contient que la dénomination, l'adresse, « Chère Madame, Cher Monsieur » et des « vous » : rien de propre à une société.

Ce refus bloquait 11 dossiers réels à une partie adverse personne physique. Il a été remplacé par le garde-fou D4, qui porte sur la cliente.

## Messages exacts

| Code | Message |
|---|---|
| `MULTI_DEFENDEURS_NON_GERE` | « Ce modèle ne gère pas encore plusieurs défendeurs : le dossier compte N parties adverses (A ; B). Aucun document n'a été généré. Pour l'instant, cet acte ne peut viser qu'une seule partie adverse. » |
| `CLIENTE_NON_SOCIETE` | « Ce modèle est rédigé pour une cliente société (« Je suis saisi des intérêts de la société … ») : la cliente de ce dossier n'en est pas une. Aucun document n'a été généré. » |
| `DESTINATAIRE_INVALIDE` | « Le destinataire choisi n'est pas une partie adverse de ce dossier. » |

**Formulaire de choix du destinataire :**
- libellé : « Destinataire de la mise en demeure » ;
- aide : « Le dossier compte N parties adverses. Une mise en demeure s'adresse à un seul destinataire : générez une lettre par partie adverse. »

**Affichage dans l'interface :** le texte exact du serveur (`error.message`) s'affiche dans une notification de 15 s. Si le formulaire est ouvert, il s'affiche aussi dans un encadré d'alerte du formulaire.

## Code

- `backend/src/services/adversaire-guard.js` (nouveau) : `resolveAdversaire`, `checkCliente`, `extractChosenId`.
- `backend/src/services/template-engine.service.js` : `sortPersons`. `parties_adverses` porte désormais l'identifiant de chaque partie.
- `backend/src/routes/template.routes.js` (`POST /templates/generate`) :
  - ordre des contrôles : cliente (D4), puis `collectData`, puis parties adverses (D1/D2), puis identité des personnes morales, puis champs requis ;
  - le destinataire est lu dans `adversaireId` ou dans le champ `destinataire.adversaire_id`, puis retiré de `additionalData`.
- `frontend/src/components/templates/MissingFieldsModal.jsx` : champ liste (verrouillé une fois le choix fait), texte d'aide, encadré pour le refus du serveur.
- `frontend/src/pages/folders/FolderDetailPage.jsx` : message exact affiché, notification de 15 s, formulaire remonté à chaque réponse.
- Bundle front déployé : `index-BNugsut4.js`.

## Contrôles

- **Back :** `npm test --runInBand` passe à **340/340**, dont 33 tests dans `tests/unit/docfix2-multi-adversaires.test.js`. Ils couvrent :
  - les règles ;
  - la route complète, testée par supertest sur une base simulée avec le vrai modèle MED ;
  - le tri ;
  - le garde-fou cliente : société, personne physique, association, type inconnu, type absent.
- **Front :** le test `MissingFieldsModal` passe à 6/6. La suite complète garde 16 échecs **déjà présents avant ce lot**, dans des fichiers non touchés (Layout, Folders, Login).
- **Réel, tenant RECETTE uniquement.** Dossiers créés :
  - `RECETTE-DOCFIX2-PM-PP` : une société et une personne physique en parties adverses ;
  - `RECETTE-DOCFIX2-PM-PM` : deux sociétés ;
  - `RECETTE-DOCFIX2-PP-SEUL` : une seule partie adverse, personne physique ;
  - `RECETTE-DOCFIX2-CLIENTE-PP` : cliente personne physique ;
  - `RECETTE-DOCFIX2-CLIENTE-ASSO` : cliente association.

  Résultats :
  - assignation à 2 parties : refusée, avec le message exact ;
  - mise en demeure à 2 parties : liste des parties dans l'ordre du dossier ; une lettre par partie, chacune sans trace de l'autre ; une personne physique peut être choisie ;
  - cliente personne physique ou association : refus `CLIENTE_NON_SOCIETE`, avant tout formulaire et sans document créé ;
  - lettre de mission et assignation avec une cliente personne physique : aucun refus lié à la cliente.
- **Non-régression** (10 documents RECETTE, comparés à la référence DOC-FIX-3) :
  - **8 documents identiques (0 écart)** ;
  - le dossier PIEGE compte déjà 2 parties adverses : ASSIGNATION-B est maintenant **refusée**, alors que la référence omettait la société en silence ;
  - MED-B, avec la société choisie, ne diffère de la référence que par le **bloc destinataire**.

## Exposition actuelle (Pragma Vox, comptages)

- **16 dossiers actifs ont une cliente non société** (personne physique). La « Mise en demeure personne morale » leur est désormais refusée.
- Aucune lettre de ce modèle n'a été générée à ce jour pour une cliente non société : les 10 existantes concernent des clientes société.

## Questions en attente de M<sup>e</sup> Bienaimé

Chaque question est suivie de la proposition par défaut (détail dans le rapport de l'étape A).

1. Un seul acte pour tous les défendeurs, ou un acte par défendeur ?
   *Proposition : un seul acte.*
2. Faut-il un « Où étant et parlant à », avec sa zone réservée au commissaire, après chaque défendeur ?
   *Proposition : oui.*
3. Mode de condamnation : solidaire, in solidum, ou chacun pour sa part ? Choisi dossier par dossier ?
   *Proposition : choix dans le formulaire, « in solidum » par défaut.*
4. Le même mode s'applique-t-il à la provision, à l'article 700 et aux dépens ?
   *Proposition : oui.*
5. Accords : « de les condamner », « CONDAMNER la société X et Monsieur Y », « Vous êtes tenu(e) » ?
6. Ordre des défendeurs : celui du dossier, modifiable ?
   *Proposition : oui.*
7. Mise en demeure à plusieurs débiteurs : une lettre par débiteur, sans mention des autres ?
   *Proposition : oui.*
8. Partie adverse ayant un avocat : faut-il écrire au confrère ?
   *Proposition : avertir sans bloquer.*
9. La lettre de mission doit-elle nommer les parties adverses ?
   *Proposition : non.*
10. **Variante de la mise en demeure pour une cliente personne physique** (par exemple « Je suis saisi des intérêts de Madame/Monsieur …, demeurant … »), et le cas d'une cliente association.

En attendant, le garde-fou D4 refuse ces cas.

## Données de test

- Les dossiers `RECETTE-DOCFIX2-*`, les clientes RECETTE ajoutées et leurs documents restent dans le tenant RECETTE.
- Décision de Jeff : ils sont conservés.

## Retour arrière

- `git revert` de ce commit, `pm2 restart lexdoc-api`, puis rebuild du front (ou remise du dist sauvegardé).
- Sauvegardes, hors dépôt :
  - `*.bak-docfix2-20261204_142724` à côté de chaque fichier modifié ;
  - dist précédent (`index-D6SIRWUR.js`) dans `/root/dist.bak-docfix2-20261204_142724`.
