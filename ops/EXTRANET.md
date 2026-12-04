# EXTRANET — Lots EXT-1 « utilisable » (points 1 à 8) et EXT-2 « transmettre » (points 9 à 11)

Date : 2026-12-04. Les rapports détaillés (hors dépôt) sont dans `/root/recette-docs/` :

| Étape | Rapport |
|---|---|
| A (état des lieux, textes, décisions) | `extA_20261204_154511/RAPPORT-EXT-A.md` |
| B (réalisation et contrôles) | `ext1B_<horodatage>/RAPPORT-EXT1-B.md`, `live-ext1.txt`, `live-ext1-cron.txt` |

## 1. Ce que fait EXT-1

| Point | Réalisation |
|---|---|
| 1. Téléchargement client | Le fichier est **déchiffré et servi par le serveur** (`GET /api/extranet/me/documents/:id/download`, pièce jointe). Il n'y a plus de lien MinIO, qui pointait vers `localhost` et était injoignable. Le contenu est vérifié identique à l'original (sha256). Les PDF, JPEG et PNG sont consultables dans le navigateur (`/view`, en bac à sable). Fichier absent du stockage : **503** avec un message lisible. |
| 2. Partage et e-mail au client | Le bouton « visible extranet » enregistre la date de partage. **Un seul e-mail par client et par dossier**, envoyé 15 minutes après le dernier partage, liste les documents. Les documents partagés **avant** EXT-1 ne déclenchent aucun envoi rétroactif. |
| 3. Historique du dossier | Nouveaux événements : document partagé ou retiré, e-mail de partage (envoyé ou **non envoyé**), document consulté, document téléchargé, invitation (envoyée ou **non envoyée**), relance, espace activé. |
| 4. Réinvitation | Un accès **actif n'est plus jamais coupé** : mot de passe et sessions conservés, le client reçoit un rappel de connexion. Pour un client déjà actif, un nouveau dossier lui est ouvert directement, avec le même mot de passe. |
| 5. Statut réel de l'e-mail | Le cabinet voit le vrai résultat : « Invitation envoyée… », « Accès créé, e-mail non envoyé : l'envoi d'e-mails n'est pas encore configuré. », ou une erreur **502** en cas d'échec. Ce statut est aussi enregistré sur l'accès. Même traitement pour le formulaire client et les relances manuelles. |
| 6. Relances d'invitation | J+3, J+7 et J+14, du lundi au vendredi entre 9 h et 18 h (heure de Paris). Chaque relance porte un **nouveau lien**. Elles s'arrêtent à l'activation. Tâche `jobs/extranet.job.js`, toutes les 15 minutes. |
| 7. Mot de passe | Lien « Mot de passe oublié ? » : 30 minutes, usage unique, 3 demandes par heure et par adresse, même réponse que l'adresse existe ou non. Réinitialisation possible, et changement depuis l'espace client (menu « Mot de passe »). Tout changement **ferme les autres sessions**. |
| 8. Sécurité des jetons | Les jetons d'activation et de réinitialisation sont stockés **hachés** (sha256) ; le jeton en clair ne figure que dans le lien. La session client dure 7 jours et porte une version du mot de passe. Messagerie et Agenda sont masqués. |

## 2. E-mails : un seul relais SMTP, désactivé tant qu'il n'est pas configuré

**L'envoi par le compte Gmail personnel (`smtp.gmail.com`, `jfper54@gmail.com`) est retiré.** Le code ne lit plus les variables `SMTP_*`, et celles-ci ont été **supprimées du `.env`** (`grep -c '^SMTP_' backend/.env` = 0). Il n'existe aucun repli vers une autre configuration.

Tout e-mail passe par `services/email.service.js` → `deliver()` et est journalisé dans `email_logs`. Tant que la configuration est incomplète :
- **rien ne part** ;
- l'e-mail est journalisé `DISABLED` / « non envoyé : envoi désactivé » ;
- l'écran du cabinet l'indique.

### Variables (`backend/.env`, lignes déjà présentes et vides)

| Variable | Rôle | Obligatoire |
|---|---|---|
| `EMAIL_SMTP_HOST` | Hôte du relais | Oui |
| `EMAIL_SMTP_PORT` | `587` par défaut (STARTTLS) ; `465` = TLS direct | Non |
| `EMAIL_SMTP_USER` | Identifiant SMTP | Non, mais **si l'un des deux est renseigné, les deux sont exigés** |
| `EMAIL_SMTP_PASSWORD` | Mot de passe ou clé SMTP (secret : ne jamais l'afficher) | Idem |
| `EMAIL_FROM_ADDRESS` | Adresse d'expédition | Oui |
| `EMAIL_FROM_NAME` | Nom affiché ; par défaut, le **nom du cabinet** | Non |
| `EMAIL_SENDING_ENABLED` | `true`, **à poser en dernier** | Oui |

- Le TLS est **toujours vérifié** (certificat du relais).
- **Reply-To** : l'e-mail du cabinet (`tenants.email`).
- L'envoi reste désactivé tant que `EMAIL_SENDING_ENABLED` ne vaut pas `true`, **et** tant que l'hôte et l'expéditeur ne sont pas renseignés et valides.

### Option 1 — Scaleway Transactional Email (domaine `pragmavox-doc.com`)

1. Dans la console Scaleway, ajouter le domaine `pragmavox-doc.com`.
2. Chez Hostinger, publier les enregistrements SPF et DKIM fournis par Scaleway, ainsi que DMARC : `_dmarc` TXT `v=DMARC1; p=none`.
3. Attendre la vérification du domaine.
4. Remplir les variables :

   | Variable | Valeur |
   |---|---|
   | `EMAIL_SMTP_HOST` | `smtp.tem.scaleway.com` |
   | `EMAIL_SMTP_PORT` | `587` |
   | `EMAIL_SMTP_USER` | Identifiant du **projet** Scaleway |
   | `EMAIL_SMTP_PASSWORD` | **Clé secrète d'API** Scaleway |
   | `EMAIL_FROM_ADDRESS` | `notifications@pragmavox-doc.com` |

### Option 2 — Relais SMTP Google Workspace du cabinet (domaine du cabinet)

1. Dans la console d'administration Google Workspace : Applications → Gmail → Routage → **Service de relais SMTP**.
2. Autoriser **uniquement l'adresse IP du serveur** (76.13.50.173), **exiger le chiffrement TLS**, et ne pas exiger d'authentification SMTP.
3. Vérifier que le SPF du domaine du cabinet inclut Google.
4. Remplir les variables :

   | Variable | Valeur |
   |---|---|
   | `EMAIL_SMTP_HOST` | `smtp-relay.gmail.com` |
   | `EMAIL_SMTP_PORT` | `587` |
   | `EMAIL_SMTP_USER` | **vide** |
   | `EMAIL_SMTP_PASSWORD` | **vide** |
   | `EMAIL_FROM_ADDRESS` | Adresse du domaine du cabinet, par exemple `notifications@<domaine-du-cabinet>` |

   Avec cette option, l'adresse d'expédition doit appartenir au domaine Workspace.

### Dans les deux cas

1. Renseigner `EMAIL_FROM_NAME` si nécessaire, puis `EMAIL_SENDING_ENABLED=true` **en dernier**.
2. Faire `pm2 restart lexdoc-api`.
3. Faire un e-mail de test réel vers `jfperrin@cap-performances.fr`, lors du lot suivant. **Aucun envoi de test n'a été fait dans EXT-1.**

Contrôle de présence, sans afficher de valeur :

```
grep -c '^EMAIL_SMTP_HOST=.' backend/.env
```

Le résultat doit valoir 1.

> **Mot de passe d'application Google (ancien compte `jfper54`).** Jeff le révoque. Les sauvegardes antérieures (`env_*.backup`, `.env.bak-*`) le contiennent encore : sa révocation le rend inutilisable.

## 2 bis. Noms de fichiers (décision B)

**Défaut corrigé.** Le dépôt d'un fichier dont le nom contenait un accent échouait (HTTP 500) : MinIO répondait `SignatureDoesNotMatch`, parce que le nom d'origine était envoyé tel quel dans les métadonnées S3. Ce défaut existait avant EXT-1.

En corrigeant, un second défaut est apparu. Multer/busboy décodait le nom reçu du navigateur en **latin1** : « signé » devenait « signÃ© » en base. Il est corrigé par `decodeUploadName`.

**Désormais** (`utils/storage-names.js`) :

| Élément | Règle |
|---|---|
| Clé de stockage | `<cabinet>/<zone>/<horodatage>-<aléa 16 hex>[-v<n>]<.ext>`. **Jamais le nom d'origine**, partout : dépôt cabinet, nouvelle version, actes générés, modèles, fiche de renseignements. |
| Métadonnées MinIO | Le nom d'origine n'y figure plus. Toute valeur non ASCII est encodée, par sécurité. |
| Nom d'origine | Conservé **tel quel en base** (`documents.originalName`), accents et emoji compris. Un chemin éventuel (`../../`) est retiré à la réception. |
| Téléchargement (cabinet, client, aperçu) | `Content-Disposition` avec un repli ASCII (`filename="…"`) et le nom exact (`filename*=UTF-8''…`, RFC 5987). L'écran du dossier côté cabinet lit `filename*`. |

**Documents existants (décision P1 de Jeff).** Les documents existants à nom accentué **qui ont un fichier** restent téléchargeables, sous leur nom d'origine. Ce cas est couvert par les tests unitaires (clé à l'ancien format, document chiffré et non chiffré) et par les contrôles réels. **Aucune migration de fichiers.**

**34 fiches sans fichier**, dont 18 à nom accentué :
- elles sont dans le dossier de test Pragma Vox `cmrkhyfo6000qoer85vgtvmz4` ;
- `bucketName` vaut `documents`, un bucket qui n'existe pas ; les clés sont `pending/…` ; il n'y a aucun objet dans MinIO ;
- elles ont toutes été créées le 2026-07-14 ;
- elles n'ont **jamais** été téléchargeables (404 « Fichier indisponible »).

**Aucune action dans EXT-1.** Elles seront traitées avec le tri des données de démonstration du cabinet, après son accord.

## 3. Décisions

### Validées par Jeff

| Décision | Appliqué |
|---|---|
| D4 | Lien de réinitialisation : 30 min, usage unique, 3 demandes par heure et par adresse |
| D5 | Session client de 7 jours, déconnexion après un changement de mot de passe |
| D7 | 30 dépôts par jour et par client, heure de Paris (`EXTRANET_UPLOAD_DAILY_QUOTA=30`) |
| D11 | Jetons hachés. Les liens en clair émis avant EXT-1 ne sont plus acceptés : ils étaient **tous expirés**. |
| D12 | Version du mot de passe dans le jeton |
| D14 | Voir § 5 |

### EN ATTENTE DE VALIDATION DU CABINET

Les valeurs ci-dessous sont appliquées par défaut. Elles se modifient **sans redéploiement**, dans `backend/.env` puis avec `pm2 restart lexdoc-api` (`config/extranet.js`).

| Décision | Valeur appliquée | Réglage |
|---|---|---|
| D2 — qui peut inviter | ADMIN et LAWYER (un ASSISTANT reçoit 403) | `EXTRANET_INVITE_ROLES=ADMIN,LAWYER` |
| D3 — validité du lien d'invitation | 7 jours, renouvelé à chaque relance | `EXTRANET_INVITE_VALIDITY_DAYS=7` |
| D6 — taille d'un dépôt client | 20 Mo par fichier (le cabinet garde 50 Mo) ; PDF, JPEG, PNG, HEIC, Word, ODT | `EXTRANET_UPLOAD_MAX_MB=20` (types : code) |
| D8 — e-mail regroupé de partage | 15 min après le dernier partage du dossier | `EXTRANET_SHARE_EMAIL_DELAY_MIN=15` |
| D9 — alerte de dépôt | Créateur du dossier et administrateurs actifs ; cloche et e-mail | Code |
| D10 — relances | J+3/J+7/J+14 (3 au plus), lundi au vendredi, 9 h–18 h, heure de Paris | `EXTRANET_REMINDER_DAYS=3,7,14`, `EXTRANET_REMINDER_WEEKDAYS=1,2,3,4,5`, `EXTRANET_REMINDER_HOURS=9-18` |
| D13 — Messagerie et Agenda | Masqués : ces écrans n'existent pas | Code |
| D15 — 13 accès expirés de février | Laissés tels quels : ils ne permettent aucune connexion | — |
| D16 — e-mail au client après son dépôt | Non : confirmation à l'écran seulement | Code |
| D17 — aperçu | PDF, JPEG et PNG dans le navigateur ; les autres types sont téléchargés | `EXTRANET_PREVIEW_MIME=application/pdf,image/jpeg,image/png` |

Autres réglages :
- `EXTRANET_RESET_VALIDITY_MINUTES` (30) ;
- `EXTRANET_RESET_MAX_PER_HOUR` (3) ;
- `JWT_EXTRANET_EXPIRES_IN` (7d).

## 4. Textes des e-mails — À VALIDER PAR LE CABINET

Les textes sont dans `backend/src/services/email-templates.js` : vouvoiement, au nom du cabinet, un bouton, aucune pièce jointe. **Ils ne partent qu'une fois le relais SMTP configuré et l'envoi activé.**

| Texte | Objet |
|---|---|
| 4.1 Invitation | « <Cabinet> – Votre espace client sécurisé » |
| 4.1 bis Rappel de connexion (client déjà actif réinvité) | « <Cabinet> – Votre espace client sécurisé » |
| 4.2 Relance d'invitation | « <Cabinet> – Rappel : votre espace client vous attend » |
| 4.3 Nouveaux documents | « <Cabinet> – N nouveau(x) document(s) dans votre espace client » |
| 4.4 Mot de passe oublié | « <Cabinet> – Réinitialisation de votre mot de passe » |
| 4.5 Alerte de dépôt au cabinet | Prêt, utilisé par le lot EXT-2 |

Les relances de demande de document et le formulaire client utilisent la même mise en page.

**Sécurité des modèles.** Toutes les valeurs (noms, titres, liens) sont **échappées**, et chaque e-mail a une version texte. Les notifications internes, qui insèrent le titre et le message, passent par la même mise en page.

## 5. Base de données

### Migration n° 1 (additive)

Migration `20261204160000_ext1_extranet_acces_partage_email`, précédée d'un `pg_dump` : `/opt/backups/lexdoc/pre-ext1_20261204_155958.dump` (mode 600, 42 tables de données).

| Table | Ajout |
|---|---|
| `client_accesses` | `activationTokenHash` (unique), `resetTokenHash` (unique), `resetTokenExpiresAt`, `passwordVersion` (0), `invitationEmailStatus`, `invitationEmailError`, `invitationEmailAt` |
| `documents` | `extranetSharedAt`, `extranetNotifiedAt` |
| `EmailStatus` | Nouvelle valeur `DISABLED` |

### D14 — seule écriture dans Pragma Vox

Elle a été faite après le `pg_dump` :
- les 33 relances `profile_completion` échues de mars sont passées en `cancelled`, **sans envoi** ;
- une entrée `audit_logs` `CLIENT_REMINDERS_CLOSED` (`cmx9674zg000210io06qqyfec`) liste les 33 identifiants.

`reminder.service` (jamais appelé) est désormais limité au type `profile_completion`.

## 6. Contrôles

| Contrôle | Résultat |
|---|---|
| Tests back (`npx jest --runInBand`) | **491/491**, dont 58 dans `tests/unit/ext1-extranet.test.js` et 13 dans `tests/unit/ext1-noms-fichiers.test.js` |
| Tests front | 74/90, **identique au commit précédent** : les 16 échecs (Layout, Folders, Login du cabinet) existaient déjà et ne touchent aucun fichier modifié |
| Contrôles réels (`live-ext1.txt`) | **69/69**, tenants RECETTE et `RECETTE-SECU1-Cabinet B`, adresses `@exemple.invalid` ; tâche planifiée réelle : **3/3** (`live-ext1-cron.txt`) |

Détail des contrôles réels :
- l'extranet en ligne vérifié **en premier** sur le domaine public ;
- dépôt chiffré par le cabinet, puis partage, puis téléchargement et aperçu par le client : **contenu identique (sha256)** ;
- isolation entre cabinets ;
- réinvitation sans coupure ;
- invitation « non envoyée » ;
- relances ;
- rôles ;
- mot de passe oublié, réinitialisation et changement ;
- noms de fichiers difficiles (accents, espaces, apostrophes typographiques, « n° », emoji, 200 caractères, « ../../ », même nom deux fois) : dépôt cabinet, puis téléchargement cabinet et client ;
- `.env` : 0 `SMTP_*`, 7 emplacements `EMAIL_*`, envoi désactivé ;
- e-mails tous `DISABLED` ;
- Pragma Vox inchangé.

Le passage réel de la tâche planifiée est dans `live-ext1-cron.txt`. Les deux arrêts précédents sont dans `passage-1-arret/` et `passage-2-arret/`.

## 6 bis. EXT-2 — Le client transmet des pièces (points 9 à 11)

### Ce que fait EXT-2

**Côté client (page d'un dossier de l'extranet) :**
- « Pièces demandées par le cabinet » : les demandes en attente, avec un bouton « Répondre » ;
- « Transmettre une pièce au cabinet » : dépôt libre, avec un message facultatif ; sur téléphone, le client peut prendre une photo ;
- « Pièces que vous avez transmises » : nom, taille, date ;
- les refus sont expliqués à l'écran : type, taille, limite du jour.

**Côté cabinet :**
- fiche dossier, nouvel onglet **« Demandes »** : créer, relancer, clôturer (composant existant `DocumentRequests`) ;
- les pièces du client sont marquées **« Client »** et « déposé par le client » dans l'onglet Documents ;
- menu « Suivi » : entrée **« Accès clients »** (`/settings/client-access`) ;
- alerte : **cloche + e-mail** (D9).

### Contrôles du dépôt client (`services/extranet-deposit.service.js`)

| Contrôle | Règle | Refus |
|---|---|---|
| Périmètre | Dossier de CE client dans CE cabinet, avec un accès extranet **activé** ; une demande doit appartenir à un tel dossier | **404** (rien n'est révélé) |
| Type réel | Signature du contenu + extension cohérente (`utils/file-type.js` → `checkClientUpload`) ; le type MIME enregistré est déduit du contenu | **415**, message listant les formats |
| Taille D6 | 20 Mo par fichier, contrôlée par l'application | **413**, « Fichier trop volumineux : 20 Mo au maximum par fichier. » |
| Au-delà de 50 Mo | Refusé par nginx (`client_max_body_size 50M`) | **413** (page nginx) ; l'écran affiche le message 20 Mo |
| Quota D7 | 30 fichiers par jour et par client, tous dossiers du cabinet, minuit heure de Paris ; les refus ne comptent pas | **429**, message clair |
| Demande déjà traitée | Une seule réponse par demande | **409** |
| Sans fichier, plusieurs fichiers | — | **400** |
| Stockage | Chiffré AES-256-GCM comme le cabinet ; clé = identifiant + extension ASCII ; nom d'origine exact en base | — |

- Le type **HEIC** est accepté pour le client seulement : la liste du cabinet est inchangée.
- La pièce déposée n'est **pas partagée** sur l'extranet : le cabinet décide.
- `createdById` (obligatoire, utilisateur du cabinet) = le **créateur du dossier**. L'auteur réel est l'accès du client (`uploadedByClientAccessId`).
- Chaque dépôt est tracé :
  - journal d'audit `DOCUMENT_UPLOADED_BY_CLIENT` ;
  - historique du dossier `extranet_depot_client` / `extranet_reponse_demande` ;
  - journal d'accès du client `API_REQUEST POST … 201 doc=…`.
- Une réponse à une demande passe la demande à **COMPLETED**, avec le document lié et la note du client.

### Alerte au cabinet (D9)

- **Destinataires** : le créateur du dossier, plus les administrateurs **actifs** du cabinet, sans doublon. Personne d'un autre cabinet.
- **Cloche** : `DOCUMENT_UPLOADED`, ou `DOCUMENT_REQUEST_FULFILLED` pour une réponse ; lien `/dossiers/<id>`.
- **E-mail** : modèle 4.5 « alerte de dépôt », par la porte d'envoi unique d'EXT-1.
  - Tant que l'envoi n'est pas configuré, il est journalisé `DISABLED` / « non envoyé ».
  - La préférence « e-mails documents » de chaque utilisateur est respectée.
- Une alerte en échec **n'annule jamais** le dépôt.

### Migration n° 2 (additive)

Migration `20261204171500_ext2_depot_client`, appliquée selon cette procédure :
1. `pg_dump` `/opt/backups/lexdoc/pre-ext2_20261204_171210.dump` (mode 600, 42 tables de données) ;
2. `migrate diff`, puis inspection ;
3. `migrate deploy`.

Le diff ne contenait que les ajouts suivants, sans dérive du schéma :

| Table | Ajout |
|---|---|
| `documents` | `uploadedByClientAccessId` (nullable, clé étrangère vers `client_accesses`, `ON DELETE SET NULL`) ; index (`uploadedByClientAccessId`, `createdAt`) pour le quota |

Au déploiement : 0 ligne modifiée sur 447 documents.

### Contrôles EXT-2

| Contrôle | Résultat |
|---|---|
| Tests back (`npx jest --runInBand`) | **535/535**, dont 44 dans `tests/unit/ext2-depot-client.test.js` |
| Tests front (`npx vitest run`) | 82/98 : les 16 échecs préexistants (Layout, Folders, Login) sont identiques à HEAD ; les 8 tests de `ExtranetTransmit.test.jsx` passent |
| Non-régression EXT-1, après déploiement | **69/69** (`non-regression-ext1/live-ext1.txt`) |
| Contrôles réels EXT-2 (`live-ext2.txt`) | **44/44**, tenants RECETTE et `RECETTE-SECU1-Cabinet B`, adresses `.invalid` |

Les contrôles réels couvrent les cas suivants :
- dépôt chiffré, avec un contenu identique au téléchargement par le cabinet ;
- alertes au bon cabinet seulement ;
- réponse à une demande ;
- attaques : autre client, autre cabinet, dossier sans accès activé, demandes d'autres dossiers, `.exe` renommé, 25 Mo et 60 Mo, 31e fichier du jour ;
- aucune réponse 5xx ;
- aucun e-mail parti ;
- Pragma Vox intact.

### Hors périmètre, à décider

- La **création** d'une demande par le cabinet n'envoie pas d'e-mail au client : il la voit dans son espace, et le cabinet peut le relancer par e-mail avec « Relancer ». Ce comportement est préexistant.
- Pas d'analyse antivirus des pièces : le contrôle porte sur le type réel et la taille.

## 7. Points connus

- **Défaut antérieur, hors EXT-1.** `routes/webhook.routes.js` appelle `uploadFile` avec ses arguments dans le mauvais ordre : le document signé DocuSign n'est jamais stocké. C'est un point connu de l'inventaire, à traiter dans le lot DocuSign.
- La limite « 3 demandes par heure » est tenue **en mémoire** : elle repart de zéro à chaque redémarrage.
- **Relance bloquée** : une relance réservée (`processing`) au moment d'un arrêt brutal reste dans cet état ; elle ne repart pas toute seule.

## Retour arrière

1. `git revert` du commit (EXT-2, puis EXT-1 si nécessaire).
2. Rebuild du front, ou restauration de `/root/dist.bak-ext2-20261204_171932` (EXT-2) ou de `/root/dist.bak-ext1-…` (EXT-1).
3. `pm2 restart lexdoc-api`.

La migration est additive : les colonnes peuvent rester en place. Les sauvegardes hors dépôt sont les fichiers `*.bak-ext1-20261204_155934` (EXT-1) et `*.bak-ext2-20261204_171139` (EXT-2), à côté de chaque fichier modifié. La colonne d'EXT-2 est nullable et peut rester en place.

## EXT-3 — Tableau de bord, documents, fiche document, affichage mobile (2026-12-04)

### Routes client (jeton extranet, `authenticateClient`)
| Route | Rôle |
|---|---|
| `GET /api/extranet/me/dashboard` | compteurs (documents partagés, nouveaux depuis la dernière visite, non consultés, dossiers actifs, demandes en attente), 5 derniers documents, 5 demandes en attente, dossiers |
| `GET /api/extranet/me/documents` | liste paginée (`page`, `pageSize` ≤ 50) ; filtres `folderId` (404 hors périmètre), `type` = pdf/image/word/other (400 sinon), `from`/`to` AAAA-MM-JJ en jour de Paris (400 si invalide), `unopened=1`, `q` (≤ 100 car., nom ou nom d'origine, sans casse) |
| `GET /api/extranet/me/documents/:id` | fiche : métadonnées + historique (partagé le / consulté le / téléchargé le) ; 404 hors périmètre |

Code : `backend/src/services/extranet-portal.service.js`. **Règle de périmètre** (identique à SECU-1, appliquée à CHAQUE requête, filtres compris) : document `visibleExtranet`, non supprimé, du tenant du jeton, dans un dossier non supprimé du client du jeton ayant au moins un accès extranet ACTIVÉ. Les filtres ne font que restreindre ce périmètre.

- « Partagé le » = `documents.extranetSharedAt` (à défaut `createdAt`) ; « consulté » / « téléchargé » = événements `extranet_document_consulte` / `extranet_document_telecharge` (EXT-1).
- « Dernière visite » = avant-dernière connexion (`client_access_logs` LOGIN) du client.

### Texte 4.6 — e-mail au client à la création d'une demande de documents
- Modèle `nouvelleDemande` (`email-templates.js`), journal `extranet-nouvelle-demande`. Au nom du cabinet, vouvoiement, un seul bouton « Voir la demande » (lien vers le dossier de l'espace client).
- **À valider par le cabinet** (texte non relu par Me Bienaimé à ce jour).
- Envoyé aux accès ACTIVÉS du dossier seulement ; sinon avertissement au cabinet « il n'a pas été prévenu ». Tant que l'envoi n'est pas configuré : journal DISABLED + historique « e-mail au client NON envoyé » + avertissement dans l'écran du cabinet.

### Mobile
- Toutes les pages extranet contrôlées en 375 × 812, 390 × 844 et 1280 × 800 (Chromium sans interface) : aucun défilement horizontal, cibles ≥ 44 px.
- Téléphone : en-tête sur une ligne (nom du cabinet tronqué), menu en 4 colonnes, filtres repliés derrière « Filtres (n) », liste des pièces transmises limitée à 5 (« Afficher les n pièces »).
- Script de contrôle : `/root/golive7-p4/ext3-captures.js` (le Chrome headless-shell a besoin de 5 bibliothèques absentes du serveur : extraites dans un dossier privé, chargé par `LD_LIBRARY_PATH` — rien d'installé sur le système).

### Déploiement
- Pas de migration. Ordre à respecter la prochaine fois : **redémarrer l'API AVANT de publier le front** (EXT-3 : front publié ~1 min avant le redémarrage → tableau de bord indisponible pendant ce laps).
