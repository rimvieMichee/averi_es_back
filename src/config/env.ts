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
  // ========== Documentation Swagger (/api/docs) : active par défaut hors production ==========
  SWAGGER_ENABLED: boolean;
  STORAGE_DRIVER: 'local' | 's3' | 'cloudinary';
  CLOUDINARY_CLOUD_NAME: string;
  CLOUDINARY_API_KEY: string;
  CLOUDINARY_API_SECRET: string;
  CLOUDINARY_FOLDER: string;
  // ========== Préfixe public de l'API (ex. https://averi-api.onrender.com) pour les liens de téléchargement signés ==========
  PUBLIC_API_URL: string;
  // ========== TLS vers PostgreSQL (Supabase) : 'true' = chiffré, certificat non vérifié (voir docs/deployment.md) ==========
  DATABASE_SSL: boolean;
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
  const d = get('STORAGE_DRIVER');
  const driver: AppEnv['STORAGE_DRIVER'] = d === 's3' || d === 'cloudinary' ? d : 'local';
  if (driver === 'cloudinary' && !(get('CLOUDINARY_CLOUD_NAME') && get('CLOUDINARY_API_KEY') && get('CLOUDINARY_API_SECRET'))) {
    throw new Error('STORAGE_DRIVER=cloudinary exige CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY et CLOUDINARY_API_SECRET');
  }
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
    SWAGGER_ENABLED: (get('SWAGGER_ENABLED') ?? String(nodeEnv !== 'production')) === 'true',
    ENABLE_SCHEDULER: (get('ENABLE_SCHEDULER') ?? 'false') === 'true',
    ALLOW_DEMO_PAYROLL_RULES: (get('ALLOW_DEMO_PAYROLL_RULES') ?? String(nodeEnv !== 'production')) === 'true',
    STORAGE_DRIVER: driver,
    CLOUDINARY_CLOUD_NAME: get('CLOUDINARY_CLOUD_NAME') ?? '',
    CLOUDINARY_API_KEY: get('CLOUDINARY_API_KEY') ?? '',
    CLOUDINARY_API_SECRET: get('CLOUDINARY_API_SECRET') ?? '',
    CLOUDINARY_FOLDER: get('CLOUDINARY_FOLDER') ?? 'averi',
    PUBLIC_API_URL: (get('PUBLIC_API_URL') ?? '').replace(/\/$/, ''),
    DATABASE_SSL: (get('DATABASE_SSL') ?? 'false') === 'true',
    STORAGE_LOCAL_DIR: get('STORAGE_LOCAL_DIR') ?? './storage-data',
    S3_ENDPOINT: get('S3_ENDPOINT') ?? 'http://localhost:9000',
    S3_ACCESS_KEY: get('S3_ACCESS_KEY') ?? '',
    S3_SECRET_KEY: get('S3_SECRET_KEY') ?? '',
    S3_BUCKET: get('S3_BUCKET') ?? 'averi-private',
  };
}
