import 'dotenv/config';
import * as argon2 from 'argon2';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../src/generated/prisma/client.js';

// ========== Amorçage de production : crée UNIQUEMENT le Super Admin (aucune donnée de démonstration) ==========
// Usage : DATABASE_URL=<url> SUPERADMIN_EMAIL=... SUPERADMIN_PASSWORD=... npm run db:bootstrap
async function main() {
  const email = process.env.SUPERADMIN_EMAIL?.trim().toLowerCase();
  const password = process.env.SUPERADMIN_PASSWORD;
  if (!email || !password) throw new Error('SUPERADMIN_EMAIL et SUPERADMIN_PASSWORD sont obligatoires');
  if (password.length < 12) throw new Error('Mot de passe : 12 caractères minimum');
  const url = new URL(process.env.DATABASE_URL!);
  url.searchParams.delete('sslmode');
  const ssl = process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined;
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url.toString(), ...(ssl ? { ssl } : {}) }) });
  try {
    if (await prisma.user.findUnique({ where: { email } })) { console.log('Le Super Admin existe déjà : rien à faire.'); return; }
    const passwordHash = await argon2.hash(password, { type: argon2.argon2id });
    await prisma.user.create({ data: { email, firstName: 'Super', lastName: 'Admin', passwordHash, isSuperAdmin: true, status: 'ACTIVE' } });
    console.log(`Super Admin créé : ${email}`);
  } finally { await prisma.$disconnect(); }
}
main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
