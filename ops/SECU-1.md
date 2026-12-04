# SECU-1 — Correction des risques de sécurité de l'inventaire

Date : 2026-12-04. Les rapports détaillés (hors dépôt) sont dans `/root/recette-docs/` :

| Étape | Rapport |
|---|---|
| A (analyse) | `secu1A_20261204_152651/RAPPORT-SECU1-A.md` |
| B, premier passage (arrêt) | `secu1B_20261204_153817/RAPPORT-SECU1-B-STOP.md` |
| Contrôles réels | `secu1B_20261204_153817/live-2.txt`, 62/62 |

## 1. Extranet client

### Constat

Quatre anciennes routes ignoraient « visible extranet » et exposaient **tous** les documents du dossier :
- `GET /dashboard` ;
- `GET /documents` ;
- `GET /documents/:id` ;
- `GET /documents/:id/download`.

Aucune n'était appelée par l'extranet en ligne. Les journaux ne montrent **aucun** appel réussi à ces routes :
- la consultation de fiche, tracée, n'a jamais eu lieu ;
- les 2 téléchargements de l'historique portaient sur un document partagé ;
- les seuls appels connus aux listes sont des tests `curl` sans jeton, faits le 30/03.

### Correctifs

- **11 routes supprimées** :
  - les 4 routes fautives ;
  - `GET /activity` ;
  - `GET /document-requests`, `GET /document-requests/:id`, `POST /document-requests/:id/respond`, `PATCH /document-requests/:id/notes` ;
  - `POST /documents/upload` ;
  - `POST /change-password`.

  Le dépôt de pièces et le changement de mot de passe seront refaits avec leurs écrans (lot EXTRANET).
- **Route finale** : toute adresse inconnue sous `/api/extranet` répond **404**. Avant, elle continuait vers les routeurs du cabinet montés sur « / », qui répondaient 401. Si une session client est présentée, la tentative est tracée dans le journal.
- **Identité du client.** Le client est reconnu par son **identifiant ET son cabinet** (`clientId`, `tenantId`) :
  - ces deux valeurs sont inscrites dans le jeton à la connexion ;
  - elles sont revérifiées en base sur l'accès à chaque requête ;
  - elles ne sont jamais déduites de l'e-mail seul.

  Concrètement :
  - `/me/folders` renvoie les dossiers de ce client dans ce cabinet ;
  - `/me/folders/:id/documents` et `/me/documents/:id/download` renvoient uniquement les documents `visibleExtranet` non supprimés d'un dossier de ce client, dans ce cabinet, ouvert à l'extranet ;
  - toute requête hors de ce périmètre répond **404**.
- **Connexion.** Un même e-mail peut exister dans deux cabinets. La connexion retient l'accès **dont le mot de passe correspond**, et non plus le premier trouvé.
- **Activation.** Seuls les accès en attente du **même client dans le même cabinet** sont activés. Avant, tous les accès portant cet e-mail l'étaient, y compris dans un autre cabinet.
- **Journal d'accès.** Pour chaque requête d'un client authentifié, `client_access_logs.action` contient :

  `API_REQUEST <MÉTHODE> <route> <code>[ doc=<id>]`

  Les entrées `LOGIN` et `DOCUMENT_DOWNLOAD:<id>` sont inchangées. Aucune migration n'a été nécessaire.

> **Reconnexion obligatoire des clients extranet.** Les jetons émis avant SECU-1 ne contiennent ni le client ni le cabinet : ils sont refusés (401). Chaque client doit se reconnecter une fois. Il n'y a aucun client réel à ce jour (27 accès de démonstration ou de recette).

## 2. Secrets : plus aucune valeur de repli

Trois valeurs de repli ont été supprimées :

| Variable | Ancien repli | Risque |
|---|---|---|
| `JWT_SECRET` (`routes/extranet.routes.js`) | `'your-secret-key'` | Si la variable manquait, **n'importe qui pouvait fabriquer un jeton client valide**. |
| `ENCRYPTION_KEY` (`services/storage.service.js`) | une **clé aléatoire tirée à chaque démarrage** | Si la variable manquait, les documents étaient chiffrés avec une clé jamais conservée, puis illisibles après le redémarrage suivant : **perte définitive des fichiers chiffrés**, sans erreur visible au moment du dépôt. |
| `DOCUSIGN_INTEGRATION_KEY`, `DOCUSIGN_SECRET_KEY` (`services/docusign.service.js`) | `''` | Appels OAuth avec des identifiants vides. |

**Nouveau module `config/required-secrets.js`**, appelé en **première ligne** de `server.js` :
- si `JWT_SECRET` ou `ENCRYPTION_KEY` manque ou est vide, le serveur **refuse de démarrer** (code 1) ;
- hors mode démo DocuSign, il exige aussi les deux clés DocuSign ;
- le message nomme la variable, **sans jamais afficher de valeur**.

En complément, `storage.service` lève une erreur explicite s'il doit chiffrer ou déchiffrer sans clé.

**Inchangé :**
- les secrets de webhook n'ont pas de repli : ils échouent fermés à la requête, avec une alerte au démarrage en production ;
- `VAPID_PUBLIC_KEY` reste avec un repli `null`, car c'est une clé **publique**.

**Présence en production** vérifiée par des tests de non-vacuité, sans affichage : tous les secrets obligatoires sont présents.

## 3. Santé

| Route | Réponse | Accès |
|---|---|---|
| `/health` et `/api/health` | `{ status, timestamp }` uniquement (plus de `uptime` ni d'`environment`) | Public |
| `/api/health/db` | `{ status: "ok" }`, ou `503 { status: "error" }` sans détail | Public |
| `/api/health/detailed` | Environnement, mémoire, comptages | `authenticate` + `requireRole('ADMIN')` : 401 sans session ou avec une session client, 403 hors ADMIN |

`scripts/healthcheck.sh` n'appelle plus que `/health` et `/api/health/db`.

## 4. Confirmation de recommandé

`POST /api/documents/:id/send-registered/confirm` exige désormais `requireRole('ADMIN')`, comme l'estimation. Un non-ADMIN reçoit 403 et le prestataire n'est pas appelé.

Historique : les 3 envois de démonstration avaient tous été faits par un ADMIN.

## 5. Retour OAuth DocuSign

- `GET /api/integrations/docusign/auth-url` est réservé à l'ADMIN.
- Le paramètre `state` est un **jeton signé** (`services/oauth-state.service.js`) :
  - clé **dérivée** du secret serveur : un jeton de session n'est pas un `state` valide, et inversement ;
  - valable 10 minutes ;
  - il contient le cabinet, l'utilisateur, l'usage `docusign-oauth` et un nonce.
- Au retour, l'application vérifie la signature, la durée et l'usage, puis, en base, que l'utilisateur est actif, ADMIN et membre de ce cabinet. Sinon : redirection `?docusign=error`, **sans appel à DocuSign et sans écriture**.
- L'usage unique du nonce est reporté au lot DocuSign, faute de migration ici (décision de Jeff).
- **`/api/documents/callback`.** Le routeur DocuSign est aussi monté sur `/documents`, mais le routeur `documents`, monté avant, exige une session du cabinet. Ce chemin répond donc **401** sans session et n'est jamais atteint. Le seul retour OAuth public est `/api/integrations/docusign/callback`. **C'est cette URL qu'il faudra déclarer dans la console DocuSign.**
- Exposition passée : 0 jeton DocuSign en base, aucun retour OAuth réussi.

## Contrôles

**Tests back : `npx jest --runInBand` → 420/420**, dont 80 dans `tests/unit/secu1-securite.test.js` :
- tentatives d'accès aux documents : non partagé, supprimé, autre dossier sans accès, autre client, autre cabinet avec le même e-mail ;
- connexion avec le même e-mail dans deux cabinets ;
- jetons forgés : `your-secret-key`, ancien format, client ou cabinet échangés, jeton de cabinet ;
- anciennes routes et route finale ;
- journal ;
- santé ;
- recommandé ;
- `state` OAuth : forgé, mauvaise clé, expiré, mauvais usage, non-ADMIN, autre cabinet, inactif, valide ;
- secrets obligatoires : serveur lancé **dans un environnement de test isolé**, sans `JWT_SECRET`, avec `JWT_SECRET` vide, sans `ENCRYPTION_KEY` → refus de démarrer, aucune valeur affichée ;
- absence de repli de secret dans le code.

**Contrôles réels : 62/62**, sur les tenants de test uniquement, avec deux redémarrages PM2.
- Le premier passage avait donné 51/62 : la route finale 404 manquait, et une attente du script était fausse. Voir le rapport d'arrêt.
- Après le second redémarrage, les routes `/me/...` de l'extranet en ligne ont été vérifiées **en premier** sur le domaine public : connexion, `/me`, dossiers, documents partagés, téléchargement, profil, formulaire. Seule l'ancienne route répond 404.

## Données de test

Toutes les données de test sont conservées. Aucune écriture dans Pragma Vox, aucun e-mail possible.
- Tenant `RECETTE-SECU1-Cabinet B`, avec un ADMIN et un ASSISTANT.
- Clients, dossiers et documents `RECETTE-SECU1-*` dans RECETTE et dans ce tenant. Les documents n'ont pas de fichier MinIO.
- Accès extranet avec des adresses `@exemple.invalid`.
- Script : `/root/golive7-p4/secu1-live.js` (hors dépôt). Les mots de passe sont dans `secu1-live-state.json`, en mode 600, jamais affichés.

## Hors périmètre (lot ENVOIS)

La clé SendingBox et les jetons DocuSign sont stockés **en clair** dans `tenant_settings`. Aucun n'est saisi aujourd'hui. Ils sont à chiffrer avant toute saisie réelle.

## Retour arrière

- `git revert` de ce commit, puis `pm2 restart lexdoc-api`.
- Sauvegardes hors dépôt : `*.bak-secu1-20261204_153052` à côté de chaque fichier modifié.
