import 'dotenv/config';
import { execSync } from 'node:child_process';
import pg from 'pg';

// ========== Base dédiée aux tests d'intégration : jamais la base de développement ==========
export default async function setup() {
  const base = new URL(process.env.DATABASE_URL!);
  // ========== Garde-fou : jamais de tests sur un serveur distant ==========
  if (!['localhost', '127.0.0.1'].includes(base.hostname)) throw new Error('Les tests exigent une base PostgreSQL locale (DATABASE_URL)');
  const testUrl = new URL(base);
  testUrl.pathname = '/averi_test';
  const admin = new pg.Client({ connectionString: base.toString() });
  await admin.connect();
  const exists = await admin.query("SELECT 1 FROM pg_database WHERE datname = 'averi_test'");
  if (exists.rowCount === 0) await admin.query('CREATE DATABASE averi_test');
  await admin.end();
  process.env.DATABASE_URL = testUrl.toString();
  execSync('npx prisma migrate deploy', { stdio: 'ignore', env: { ...process.env, DATABASE_URL: testUrl.toString(), DIRECT_URL: testUrl.toString() } });
}
