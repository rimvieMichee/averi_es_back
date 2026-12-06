// ========== Validation de l'environnement au démarrage : échec rapide si une variable critique manque ==========
export interface AppEnv {
  NODE_ENV: string;
  PORT: number;
  DATABASE_URL: string;
  JWT_ACCESS_SECRET: string;
  ACCESS_TTL_SECONDS: number;
  REFRESH_TTL_DAYS: number;
  COOKIE_SECURE: boolean;
  WEB_ORIGIN: string;
  ALLOW_DEMO_PAYROLL_RULES: boolean;
  ENABLE_SCHEDULER: boolean;
  STORAGE_DRIVER: 'local' | 's3';
  STORAGE_LOCAL_DIR: string;
  S3_ENDPOINT: string;
  S3_ACCESS_KEY: string;
  S3_SECRET_KEY: string;
  S3_BUCKET: string;
}

export function validateEnv(raw: Record<string, unknown>): AppEnv {
  const get = (k: string): string | undefined => (typeof raw[k] === 'string' && raw[k] !== '' ? (raw[k] as string) : undefined);
  const nodeEnv = get('NODE_ENV') ?? 'development';
  const secret = get('JWT_ACCESS_SECRET');
  const databaseUrl = get('DATABASE_URL');
  if (!databaseUrl) throw new Error('DATABASE_URL est obligatoire');
  if (!secret || secret.length < 32) throw new Error('JWT_ACCESS_SECRET est obligatoire (32 caractères minimum)');
  return {
    NODE_ENV: nodeEnv,
    PORT: Number(get('PORT') ?? 3000),
    DATABASE_URL: databaseUrl,
    JWT_ACCESS_SECRET: secret,
    ACCESS_TTL_SECONDS: Number(get('ACCESS_TTL_SECONDS') ?? 900),
    REFRESH_TTL_DAYS: Number(get('REFRESH_TTL_DAYS') ?? 7),
    COOKIE_SECURE: (get('COOKIE_SECURE') ?? String(nodeEnv === 'production')) === 'true',
    WEB_ORIGIN: get('WEB_ORIGIN') ?? 'http://localhost:4200',
    // ========== Les règles de démonstration ne peuvent PAS être approuvées en production sauf dérogation explicite ==========
    ENABLE_SCHEDULER: (get('ENABLE_SCHEDULER') ?? 'false') === 'true',
    ALLOW_DEMO_PAYROLL_RULES: (get('ALLOW_DEMO_PAYROLL_RULES') ?? String(nodeEnv !== 'production')) === 'true',
    STORAGE_DRIVER: get('STORAGE_DRIVER') === 's3' ? 's3' : 'local',
    STORAGE_LOCAL_DIR: get('STORAGE_LOCAL_DIR') ?? './storage-data',
    S3_ENDPOINT: get('S3_ENDPOINT') ?? 'http://localhost:9000',
    S3_ACCESS_KEY: get('S3_ACCESS_KEY') ?? '',
    S3_SECRET_KEY: get('S3_SECRET_KEY') ?? '',
    S3_BUCKET: get('S3_BUCKET') ?? 'averi-private',
  };
}
