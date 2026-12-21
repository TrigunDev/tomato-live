import 'dotenv/config';

const isProduction = process.env.NODE_ENV === 'production';

if (isProduction) {
  const missing: string[] = [];

  if (!process.env.DATABASE_URL) missing.push('DATABASE_URL');
  if (!process.env.REDIS_URL) missing.push('REDIS_URL');
  if (!process.env.JWT_SECRET) missing.push('JWT_SECRET');
  if (!process.env.WEBHOOK_SECRET) missing.push('WEBHOOK_SECRET');

  if (missing.length > 0) {
    throw new Error(`Missing required production environment variables: ${missing.join(', ')}`);
  }

  if (
    process.env.JWT_SECRET === 'dev-only-change-me' ||
    (process.env.JWT_SECRET?.length ?? 0) < 32
  ) {
    throw new Error('Production JWT_SECRET must be a strong secret of at least 32 characters');
  }

  if (process.env.EVAL_ENABLED === 'true') {
    throw new Error('EVAL_ENABLED must not be true in production');
  }
}

export const env = {
  port: Number(process.env.PORT ?? 3000),
  databaseUrl: process.env.DATABASE_URL!,
  redisUrl: process.env.REDIS_URL ?? 'redis://localhost:6379',
  jwtSecret: process.env.JWT_SECRET ?? 'dev-only-change-me',
  jwtExpiresIn: process.env.JWT_EXPIRES_IN ?? '7d',
  webhookSecret: process.env.WEBHOOK_SECRET ?? 'whsec_aiopen_r2_test',
  groqApiKey: process.env.GROQ_API_KEY ?? '',
  supportAiModel: process.env.SUPPORT_AI_MODEL ?? 'llama-3.3-70b-versatile',
  evalEnabled: process.env.EVAL_ENABLED === 'true',
  dispatchRadiusKm: Number(process.env.DISPATCH_RADIUS_KM ?? 5),
  offerTtlSeconds: Number(process.env.OFFER_TTL_SECONDS ?? 30),
  locationTtlSeconds: Number(process.env.LOCATION_TTL_SECONDS ?? 60),
};
