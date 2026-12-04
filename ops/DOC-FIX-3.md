# DOC-FIX-3 — Mise en page des modèles Pragma Vox (assignation, lettre de mission, mise en demeure)

Date : 2026-12-04. Validé par Jeff dans Word (LM__R0_base, ASSIGNATION__R0_base).
Rapport détaillé (hors dépôt) : `/root/recette-docs/20261204_131702/RAPPORT-3B.md`.

## Décisions

- **D1** : PDF envoyé aux tiers hors de ce lot. Un futur lot « ENVOIS » convertira les documents avec LibreOffice côté serveur. La mise en page doit donc être juste dans Word ET dans LibreOffice.
- **D2** : page 1 avec le logo et les mentions du cabinet ; pages 2 et suivantes avec « Page X sur Y ». Le logo Pragma Vox inutilisé (≈ 900 Ko) est retiré des 3 modèles.
- **D3** : les zones du commissaire de justice, les zones de rédaction de l'avocat et la position du destinataire de la mise en demeure (fenêtre de l'enveloppe) gardent leur hauteur actuelle, au point près.
- **Règle absolue** : aucun mot du texte juridique ne change. Le script de transformation compare tous les mots et toutes les balises (corps, en-têtes, pieds) avant et après, et s'arrête au moindre écart. Exceptions, listées explicitement :
  1. surlignage retiré (assignation 11, lettre de mission 22) ;
  2. métadonnées vidées ;
  3. balises `{#postulant_present}` et `{/postulant_present}` ajoutées dans l'assignation, dans des paragraphes qui ne contiennent qu'elles ;
  4. pied « Page X sur Y » ajouté à la lettre de mission et à la mise en demeure ;
  5. logo inutilisé retiré de l'en-tête « première page » de l'assignation.

## Ce qui change

### Modèles

Les modèles sont déposés dans MinIO (`pragmavox/*.template.docx`) ET dans `backend/templates/pragmavox/`, avec des empreintes identiques.

- **Pagination par règles**, jamais par des paragraphes vides ni par des sauts manuels :
  - paragraphes vides retirés : 84 (assignation), 93 (lettre de mission), 37 (mise en demeure) ;
  - veuves et orphelines activé explicitement dans les styles ;
  - un titre, ou une phrase finissant par « : », reste avec la suite ;
  - aucune ligne de tableau ne peut être coupée ;
  - tableau des honoraires entier ; tableau flottant rendu « en ligne », toujours aligné à droite ;
  - ligne d'en-tête du tableau RGPD répétée en haut de page ;
  - saut de page imposé uniquement avant « BORDEREAU DE PIÈCES » et « RGPD ».
- **Zones à hauteur imposée (D3)** : chaque zone est un seul paragraphe vide à interligne **exact**.
  - Pourquoi pas un « espace après » : LibreOffice fusionne l'espace après d'un paragraphe et l'espace avant du suivant (il prend le plus grand) au lieu de les additionner. On perdait 6 pt.
  - Hauteurs mesurées, identiques avant et après :

    | Zone | Hauteur |
    |---|---|
    | L'AN → À LA REQUÊTE | 39,6 pt |
    | J'AI → DONNÉ | 99,0 pt |
    | Où étant → D'AVOIR | 41,1 pt |
    | RAPPEL DES FAITS | 100,4 pt |
    | En droit | 79,2 pt |
    | En fait | 39,6 pt |
    | Destinataire de la mise en demeure | y = 223,1 pt (7,9 cm) |

- **Une liaison ne relie que ce qui doit rester ensemble** : un titre et son 1er paragraphe, une phrase « : » et sa suite, le bloc de signature, le dispositif. Aucune chaîne ne dépasse une demi-page, sauf les deux exceptions ci-dessous.
  - « Où étant et parlant à » et sa zone sont liés à la désignation de la partie assignée qui PRÉCÈDE, et non au cadre « D'AVOIR À COMPARAÎTRE » qui suit. Assignation de base : 4 pages au lieu de 6.
- **Bloc d'adresse du destinataire de la mise en demeure** :
  - dénomination, adresse, « Par Mail » et « Par LRAR » sont alignés à gauche ;
  - le retrait de 1re ligne de l'adresse est reporté dans le retrait gauche : la 1re ligne ne bouge pas, et les lignes suivantes s'alignent dessous au lieu de partir 1,25 cm plus à gauche.
- **Paragraphes de texte juridique contenant une adresse** (désignations des parties et des avocats) : ils restent justifiés. Le réglage `doNotExpandShiftReturn` est activé dans les 3 modèles : une ligne terminée par un saut de ligne manuel, par exemple une adresse saisie sur plusieurs lignes, n'est plus étirée. Vérifié dans LibreOffice.
- **Pied « Page X sur Y »** ajouté à la lettre de mission et à la mise en demeure ; métadonnées vidées ; surlignage retiré ; médias orphelins retirés. La lettre de mission passe de 770 à 55 Ko, la mise en demeure de 763 à 49 Ko.

### Code

- `services/docx-branding.js` (nouveau) :
  - `applyBranding` n'écrase plus aucune partie du modèle : le logo et les mentions vont dans `headerLexdoc.xml` et `footerLexdoc.xml` ;
  - si le modèle a une « première page différente », le branding va en page 1 et le pied « Page X sur Y » du modèle est conservé pour les pages 2 et suivantes ; sinon, le branding va sur toutes les pages, comme avant ;
  - `fixMailtoLinks` : un lien e-mail suit l'adresse affichée ; si le texte affiché n'est pas une adresse, le lien est retiré et le texte conservé.
- `template-engine.service.js` :
  - utilise `docx-branding` (222 lignes de l'ancien branding retirées) ;
  - ajoute `postulant.present`, qui conditionne le bloc « avocat postulant » de l'assignation.
- `tests/unit/docfix3-branding.test.js` : 11 tests.
  - branding sans écrasement, y compris avec un préfixe d'espace de noms quelconque ;
  - liens mailto ;
  - bloc postulant ;
  - contrôle des 3 modèles livrés : veuves et orphelines explicite, aucun surlignage, aucun saut manuel, toutes les lignes de tableau insécables, aucun tableau flottant, métadonnées vides, aucun média orphelin, pied « Page X sur Y » présent.

## Exceptions validées (Jeff, 2026-12-04)

### 1. Dispositif de l'assignation : de « PAR CES MOTIFS » à « SOUS TOUTES RÉSERVES »

- Un seul bloc, de 40 à 52 % d'une page. Justification : le dispositif n'est jamais coupé.
- Conséquence acceptée : la page qui précède peut être remplie à moins de 60 % (1 variante de test sur 61).

### 2. Bloc de signature de la lettre de mission

- Contenu du bloc unique : dernier paragraphe du texte (« Le client est informé que la saisine du médiateur… »), « Fait à », date, cadre de signature du client, « Je vous prie de croire… », nom, signature de l'avocat.
- Le dernier paragraphe peut se couper : seules ses dernières lignes doivent suivre (2 au moins, règle des veuves et orphelines).
- **Justification** : une signature n'est jamais seule sur une page, ni séparée de la date et de l'autre signataire. L'option « 2 blocs », qui respectait la demi-page, laissait dans 24 variantes de test une page avec la seule formule de politesse et la signature de l'avocat. Elle a été écartée.
- **Conséquence acceptée, dans ce seul cas** : la page qui précède le bloc peut être remplie à moins de 60 %. Test de résistance : 24 variantes de test sur 59 (S17 à S41), remplissage de 12 à 33 %. Les variantes réelles ne sont pas concernées.
- Hauteurs mesurées dans le rendu LibreOffice (hauteur utile de page = 700 pt, A4, marges de 2,5 cm) : bloc entier ≈ 546 pt, soit **78 % d'une page** ; cadre de signature du client ≈ 232 pt, soit **8,2 cm**.

## Note pour la revue avec Me Bienaimé (rien modifié)

- La hauteur du cadre de signature du client (≈ 8,2 cm) porte le bloc de signature à **78 % d'une page**.
- **Pour passer sous 50 %** (≤ 350 pt), le bloc devrait perdre environ 196 pt (6,9 cm). Le cadre ne mesurerait plus qu'environ **1,3 cm** : ce n'est pas réaliste.
- **Réduction raisonnable** : un cadre de 4 cm porterait le bloc à environ 61 % d'une page. La page qui précède serait moins souvent sous-remplie, sans supprimer l'exception.
- **Alternative à soumettre** : faire signer le client sur une page d'acceptation distincte.

## Limite connue : adresse du destinataire de 16 lignes et plus (mise en demeure)

- Le bloc destinataire commence à une position fixe (7,9 cm, D3).
- Au-delà d'environ 15 lignes d'adresse (variantes de test S16 à S56, jusqu'à 56 lignes ajoutées), le bloc est plus haut que la place disponible en page 1 et se coupe forcément.
- Une adresse réelle fait 2 à 5 lignes. Aucune variante réelle n'est concernée. Limite acceptée ; la fenêtre n'est pas déplacée.

## Résultats : test de résistance avant / après

**Méthode** :
- 181 variantes générées en mémoire par le vrai moteur sur le dossier RECETTE : variantes réelles, plus S01 à S56, qui ajoutent 1 à 56 lignes pour faire tomber les sauts de page à tous les endroits. Elles comprennent une variante avec avocat postulant.
- Rendu LibreOffice 24.2.
- Analyse exacte par signets invisibles exportés en destinations PDF : chaque paragraphe a sa page et sa position.
- Le même analyseur est appliqué AVANT (modèles d'origine) et APRÈS.

| Variantes avec au moins un défaut | AVANT | APRÈS |
|---|---|---|
| Assignation | 60/60 | **1/61** : page à 49 % avant le dispositif (exception 1) |
| Lettre de mission | 59/59 | **0/59**, plus 24 variantes de test signalées à part (exception 2) |
| Mise en demeure | 52/61 | **41/61**, toutes de S16 à S56 (limite d'adresse ci-dessus) |

Défauts AVANT, que l'on ne retrouve plus APRÈS hors exceptions et limite :

| Défaut | Assignation | Lettre de mission | Mise en demeure |
|---|---|---|---|
| Titre en bas de page | 60 | 38 | 3 |
| Page de moins de 5 lignes | 36 | 34 | 9 |
| Page blanche | 9 | 3 | 1 |
| Dispositif ou comparution coupé | 31 + 6 | — | — |
| Ligne de tableau coupée | — | 45 | — |
| Tableau sans en-tête répété | — | 59 | — |
| HONORAIRES séparé de son tableau | — | 18 | — |
| Bloc de signature coupé | — | 59 | 18 |
| Signature seule sur une page | — | — | 9 |
| Lieu / date / références coupés | — | — | 6 |
| Page < 60 % | 29 | — | — |

Nombre de pages : assignation de 6–7 à 4–6, lettre de mission de 6–8 à 6–7.

**Texte** : les 10 documents RECETTE régénérés par la vraie route sont identiques, mot pour mot, à la référence DOC-FIX-1. Seule exception : le bloc postulant de l'assignation, qui s'imprimait vide (« Maître , Avocat au barreau , demeurant ») et n'apparaît plus en l'absence de postulant.

## Retour arrière

- **Modèles** :
  - versions d'origine : `/root/backups-docfix3/before_20261204_131240/` (`local/` et `minio/`, avec `SHA256SUMS`) ;
  - versions intermédiaires : `v1_deployed_*`, `v2_deployed_*`, `v3_deployed_*` dans `/root/backups-docfix3/` ;
  - remettre le fichier voulu dans `backend/templates/pragmavox/` ET dans MinIO (`storageService.uploadFile(buffer, 'pragmavox/<nom>.template.docx', meta, false)`), puis vérifier que les empreintes sont identiques.
- **Code** : `git revert` du commit DOC-FIX-3, puis `pm2 restart lexdoc-api`.
- **Outils** (hors dépôt) : `/root/golive7-p4/p3b/`.
  - `transform.py` : transformation, rejouable sur les sauvegardes d'origine ;
  - `gen-variants.js` et `analyse2.py` : test de résistance ;
  - `zones.py` : hauteur des zones ;
  - `compare-strict.py` : contrôle du texte.

## Dette notée (rien fait)

- Supprimer la route `POST /templates/generate/force` :
  - aucune interface ne l'utilise ;
  - elle est ouverte à tout utilisateur connecté ;
  - elle réécrit la fiche client sans contrôle ni trace (date de naissance lue au format américain ; nom qui écrase le `lastName` d'une personne morale).
- Les 4 modèles génériques ne sont pas traités : ils gardent leurs paragraphes vides et la métadonnée « Un-named ».
