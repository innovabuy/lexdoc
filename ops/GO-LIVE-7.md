# GO-LIVE-7 — HTTPS sur pragmavox-doc.com (2026-12-04)

## Décisions (Jeff)
- Domaine de production : **https://pragmavox-doc.com** (canonique). `www` → 301 vers le domaine nu.
- `app.lexdoc.fr` abandonné. Accès par IP **coupé** : HTTP → 301 vers le domaine, HTTPS → handshake refusé.
- DNS (registrar, hors serveur) : `A @ = 76.13.50.173`, `CNAME www → pragmavox-doc.com`, aucun AAAA.
- Pas de HSTS pour l'instant (décision ultérieure).

## Nginx — `ops/nginx/lexdoc.conf` (copie de `/etc/nginx/sites-available/lexdoc`)
1. `:80 default_server` (tous Host) → `301 https://pragmavox-doc.com$request_uri`, posé dans `location /`
   pour que le challenge ACME injecté par certbot (`location = /.well-known/acme-challenge/…`) reste prioritaire.
2. `:443 www.pragmavox-doc.com` → 301 vers le domaine nu.
3. `:443 pragmavox-doc.com` → application (front `frontend/dist`, `/api/` et `/uploads/` → `127.0.0.1:4000`).
4. `:443 default_server` → `ssl_reject_handshake on` (IP / nom inconnu : aucun certificat exposé).

## Certificat
- `certbot certonly --nginx -d pragmavox-doc.com -d www.pragmavox-doc.com --deploy-hook "systemctl reload nginx"`
  (compte ACME existant réutilisé). Renouvellement : `certbot.timer`, `renew_hook = systemctl reload nginx`,
  `certbot renew --dry-run` OK. Clés dans `/etc/letsencrypt` — **jamais versionnées**.

## Application
- `backend/.env` (non versionné) : `FRONTEND_URL`, `CLIENT_PORTAL_URL`, `FRONTEND_CLIENT_URL`, `API_URL`
  = `https://pragmavox-doc.com` (**sans** `/api` : le code construit `${API_URL}/api/webhooks/…`) ;
  `DOCUSIGN_WEBHOOK_URL`, `DOCUSIGN_REDIRECT_URI`, `SENDINGBOX_CALLBACK_URL` sur le nouveau domaine.
  Les trois premières sont les **seules origines CORS** autorisées en production.
- `frontend/.env` (non versionné) : `VITE_API_URL=/api` (relatif). Bundle sans IP ni `lexdoc.fr`.
- Non modifiés (hors périmètre) : `SENDINGBOX_API_URL`, `UNIVERSIGN_*`, `VAPID_SUBJECT`, `VITE_APP_URL` (inutilisé).

## Reste à faire (hors serveur)
- Console DocuSign (au passage en identifiants réels, `DEMO_MODE` encore actif) : Connect →
  `https://pragmavox-doc.com/api/webhooks/docusign` ; Redirect URI OAuth → valeur de `DOCUSIGN_REDIRECT_URI`.

## Retour arrière
- Nginx : `cp -p /etc/nginx/sites-available/lexdoc.bak-golive7-20261204_095702 /etc/nginx/sites-available/lexdoc && nginx -t && systemctl reload nginx`
- `.env` : restaurer `backend/.env.bak-golive7-20261204_095702` et `frontend/.env.bak-golive7-20261204_095702`,
  `dist` : `frontend/dist.bak-golive7-20261204_105349`, puis `pm2 restart lexdoc-api`.
