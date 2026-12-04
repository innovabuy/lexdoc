# FORCE-DEL — Suppression de la route `POST /api/templates/generate/force`

Date : 2026-12-04. Dette relevée en DOC-FIX-1 (étape C) et DOC-FIX-3.

## Pourquoi

- **Aucune interface ne l'appelait.** Le bouton « Générer quand même » a été retiré en GO-LIVE-6 (`6b69a24`). Il n'y a d'appel ni dans le front, ni dans l'extranet, ni dans les bundles déployés.
- **Elle était ouverte à tout utilisateur connecté.**
- **Elle réécrivait la fiche client et le dossier avec les champs saisis au formulaire (`clientUpdates`)**, sans contrôle ni trace :
  - la date de naissance était lue au format américain : « 12/05/1978 » devenait le 5 décembre ;
  - le nom écrasait le `lastName` d'une personne morale ;
  - l'ancienne valeur n'était conservée nulle part.

## Inventaire préalable (lecture seule)

| Où | Résultat |
|---|---|
| Front, extranet, bundles déployés | aucun appel (`foldersApi.js` ne garde qu'un commentaire historique) |
| Back | la route seule ; mentions en commentaire dans `audience.service.js` et `template-source.js` |
| Tests | aucun test propre à `/force` |
| Scripts de recette (`/root/golive7-p4/`) | `recette-A.js` et `recette-A-docfix1.js` l'utilisaient en repli pour les modèles génériques → adaptés : plus de repli, l'erreur est rapportée |
| Script d'audit `force-impact.js` | lecture seule, ne cite la route qu'en commentaire |
| Documentation | historique (`PHASE_2C_RESULT.md`, `AUDIT_PRODUCTION.md`), laissée telle quelle ; `ops/DOC-FIX-1.md` et `ops/DOC-FIX-3.md` décrivent la dette |
| Cron et autres scripts | aucun |
| Journaux nginx (20/11 → 04/12) | aucun appel à `/force`. Indice faible : aucun appel à `/generate` non plus sur la période. |

## Ce qui change

- `routes/template.routes.js` : la route `/generate/force` et son bloc `clientUpdates` sont supprimés (195 lignes).
  - `/generate` est désormais le seul chemin de génération.
  - `loadTemplateSource`, utilisé par `/generate`, est conservé.
- `services/audience.service.js` : l'origine `generation_force` est retirée (plus aucun appelant). Les événements de chronologie déjà enregistrés gardent leur description, stockée en texte.
- `services/template-source.js` : commentaire mis à jour.
- `tests/unit/forcedel-route.test.js` (3 tests) : la route n'est plus déclarée, `POST /generate` l'est toujours, et `clientUpdates` / `_forceGenerate` ont disparu du code.

## Contrôles

- `npm test --runInBand` : **307/307**, soit 304 + 3 nouveaux. Aucun test n'était propre à `/force`.
- Un seul redémarrage PM2 : `online`, `/api/health` 200.
- Réel, tenant RECETTE uniquement :
  - `POST /templates/generate/force` répond **404**, et la fiche client RECETTE n'est **pas modifiée** (`updatedAt` et nom identiques) ;
  - `POST /templates/generate` produit les 10 documents RECETTE : les 3 modèles Pragma Vox et 2 modèles génériques, sur les 2 dossiers, sans repli ;
  - texte identique à la référence (seul écart : le bloc postulant absent de l'assignation, attendu depuis DOC-FIX-3).

## Retour arrière

- `git revert` de ce commit, puis `pm2 restart lexdoc-api`.
- Sauvegardes des fichiers modifiés : `*.bak-forcedel-20261204_141318`, à côté de chaque fichier, hors dépôt.
