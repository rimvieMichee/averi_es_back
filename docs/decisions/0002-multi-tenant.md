# ADR 0002 — Multi-tenant (2026-12-06)
**Décision** : base et schéma partagés, `companyId` sur toute entité d'entreprise.
- Le tenant vient d'un `AuthContext` serveur (userId, companyId, rôles, permissions), construit depuis les `CompanyMembership` actives. Jamais du body ni d'un filtre client.
- Un PrismaService « scopé » injecte `companyId` dans toutes les lectures et écritures ; accès brut réservé au module platform.
- Unicité par tenant : `@@unique([companyId, ...])`. Clés étrangères composées `(companyId, id)` pour interdire les liens inter-entreprises.
- Ressource d'un autre tenant : 404.
- PostgreSQL Row Level Security : défense en profondeur, étudiée en phase 9.
**Conséquence** : tests d'accès croisé à deux entreprises dès la phase 3.
