import 'dotenv/config';

// ========== Environnement des tests e2e : base dédiée, secret jetable ==========
const url = new URL(process.env.DATABASE_URL!);
url.pathname = '/averi_test';
process.env.DATABASE_URL = url.toString();
process.env.NODE_ENV = 'test';
process.env.JWT_ACCESS_SECRET = 'test-secret-test-secret-test-secret-123456';
process.env.COOKIE_SECURE = 'false';
