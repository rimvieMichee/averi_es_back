import 'dotenv/config';

// ========== Environnement des tests e2e : base dédiée, secret jetable ==========
const url = new URL(process.env.DATABASE_URL!);
// ========== Garde-fou : les tests créent et vident des bases, jamais sur un serveur distant ==========
if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('Les tests exigent une base PostgreSQL locale (DATABASE_URL)');
url.pathname = '/averi_test';
process.env.DATABASE_URL = url.toString();
process.env.NODE_ENV = 'test';
delete process.env.DIRECT_URL;
process.env.DATABASE_SSL = 'false';
process.env.STORAGE_DRIVER = 'local';
process.env.JWT_ACCESS_SECRET = 'test-secret-test-secret-test-secret-123456';
process.env.COOKIE_SECURE = 'false';
