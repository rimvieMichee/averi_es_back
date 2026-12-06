# Déploiement, exploitation et conformité (phase 9)

## Déploiement
- API : `Dockerfile` multi-étapes (utilisateur non-root, `prisma migrate deploy` au démarrage). Variables : voir `src/config/env.ts` (`DATABASE_URL`, `JWT_ACCESS_SECRET` ≥ 32 car., `COOKIE_SECURE=true`, `WEB_ORIGIN`, `STORAGE_DRIVER=s3` + `S3_*`, `ENABLE_SCHEDULER=true` sur une instance ou plus (verrou PostgreSQL)).
- Web : `ng build` produit des fichiers statiques ; servir derrière le même domaine que l'API (reverse proxy `/api` -> API) pour que les cookies httpOnly + CSRF fonctionnent sans CORS. Voir `averiweb/Dockerfile` et `nginx.conf`.
- `ALLOW_DEMO_PAYROLL_RULES` est faux en production : une paie calculée avec des règles de démonstration ne peut pas être approuvée.
- TLS obligatoire en production (HSTS déjà émis par l'API).

## Sauvegarde / restauration
- Sauvegarde quotidienne `pg_dump -Fc` + archivage WAL ; test de restauration trimestriel documenté. Fichiers : versionnage du bucket S3/R2. Rien n'est jamais supprimé par l'application (archivage logique).

## Tâches périodiques
- `SchedulerService` (toutes les heures, verrou consultatif PostgreSQL) : cycle des abonnements, contrats échus, alertes d'expiration. Idempotent. Le même cycle reste déclenchable à la main (`POST /platform/subscriptions/sweep`).

## Sécurité : revue de la phase 9
- `npm audit --omit=dev` : 3 vulnérabilités « high » liées à la chaîne CLI de Prisma (`effect` via `@prisma/config`), outil de migration non exposé au trafic ; surveiller la mise à jour de Prisma. La CI échoue seulement sur « critical ».
- Contrôles en place : Argon2id, cookies httpOnly, CSRF, verrouillage de compte, limitation de débit, 404 inter-entreprises, permissions refusées par défaut, journal d'audit append-only (trigger), snapshots figés (triggers), idempotence des paiements, validation binaire des fichiers, URL signées courtes, anti-injection CSV.
- Row-Level Security PostgreSQL : étudiée, non activée (le filtrage par `companyId` + clés étrangères composites est testé par l'e2e d'isolation) ; à envisager en défense en profondeur.

## Limites connues (à traiter avant production réelle)
- Aucune règle de paie réelle (CNSS/IUTS) : l'entreprise doit faire valider un jeu de règles par un professionnel avant d'activer la production.
- Pas d'antivirus sur les fichiers déposés, pas de fournisseur d'e-mail réel (journalisation en développement), pas d'authentification à deux facteurs.
- Mention légale des bulletins à fournir par l'entreprise ; format de bulletin à faire valider.
- Politique de clôture de période (tout payé exigé) et lecture seule en cas de suspension : hypothèses à confirmer (annexe B du cahier des charges).
- Tests de charge et tests navigateur automatisés (Playwright) non réalisés ; vérification visuelle manuelle effectuée sur la connexion, le tableau de bord et le détail de paie.

## Supabase + Cloudinary + Render (mise en place réalisée)
- **Base** : Supabase, pooler « session » `aws-1-eu-west-1.pooler.supabase.com:5432` (l'hôte direct `db.<ref>.supabase.co` est IPv6 seulement : inutilisable sur Render gratuit). Migrations déjà appliquées (41 tables, 20 triggers). `DATABASE_SSL=true` chiffre la connexion ; le certificat du pooler n'est pas vérifié (à durcir en important le CA Supabase).
- **Fichiers** : `STORAGE_DRIVER=cloudinary`, ressources brutes en `authenticated` (aucun accès public, vérifié : 404 sans signature). Le navigateur ne voit jamais l'URL Cloudinary : l'API relit le fichier et le sert via un lien Averi signé de 60 s (`PUBLIC_API_URL` + `/api/v1/files/download`). Dossier : `CLOUDINARY_FOLDER` (averi).
- **Premier compte** : `DATABASE_URL=<url> DATABASE_SSL=true SUPERADMIN_EMAIL=... SUPERADMIN_PASSWORD=<12+ car.> npm run db:bootstrap` (aucune donnée de démonstration). Puis, dans l'interface plateforme : créer un forfait, une version de règles, une entreprise.
- **Render** : `render.yaml` (variables `sync: false` à saisir dans le tableau de bord). Le démarrage exécute `prisma migrate deploy`.
- **Cookies** : ils sont `SameSite=Strict` ; le front doit donc être servi sur le MÊME domaine que l'API (réécriture `/api/*` vers Render, par ex. règle `/api/*  https://<api>.onrender.com/api/:splat  200` sur Netlify/Vercel, ou nginx), sinon la connexion ne tiendra pas.
- Garde-fous : les tests refusent de tourner sur une base non locale ; `REMOTE_DATABASE_URL` n'est jamais lue par l'application.

- **Swagger** : `/api/docs` (JSON : `/api/docs-json`), activé par `SWAGGER_ENABLED=true` (par défaut hors production). Sur Render : `https://<api>.onrender.com/api/docs`. Pour tester les routes protégées, connectez-vous via `POST /auth/login` dans Swagger : les cookies sont conservés par le navigateur, puis renseignez `X-CSRF-Token` avec la valeur du cookie `averi_csrf` pour les écritures.
