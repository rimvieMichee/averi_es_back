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
  };
}
