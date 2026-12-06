# ADR 0004 — Stockage des fichiers (2026-12-06)
- Bucket privé compatible S3 (Cloudflare R2 en production, MinIO en local) ; métadonnées dans `StoredFile`.
- Clé objet : `{companyId}/{catégorie}/{uuid}` ; le nom d'origine n'est jamais utilisé comme clé.
- Upload : contrôle MIME réel, extension, taille max configurable, nom assaini.
- Téléchargement : contrôle de permission et de propriété, puis URL signée de 60 secondes. Aucun lien public permanent.
- Téléchargements de documents sensibles audités.
