import dotenv from 'dotenv';

dotenv.config();

function parsePositiveInteger(value: string | undefined, fallback: number): number {
  if (value === undefined || value.trim() === '') {
    return fallback;
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed < 1) {
    return fallback;
  }
  return parsed;
}

export const env = {
  nodeEnv: process.env.NODE_ENV ?? 'development',
  port: Number(process.env.PORT ?? 8080),
  serviceName: process.env.SERVICE_NAME ?? 'dys-api-fsc',
  httpJsonBodyLimit: process.env.HTTP_JSON_BODY_LIMIT ?? '15mb',
  mongodbUri: process.env.MONGODB_URI ?? '',
  mongodbDbName: process.env.MONGODB_DB_NAME?.trim() || 'falabellaDB',

  // Seller Center
  scEndpoint: (process.env.SC_ENDPOINT ?? 'https://sellercenter-api.falabella.com').replace(/\/+$/, ''),
  scUserId: process.env.SC_USER_ID ?? '',
  scApiKey: process.env.SC_API_KEY ?? '',
  scVersion: process.env.SC_VERSION ?? '1.0',
  scGscFacilityId: process.env.SC_GSC_FACILITY_ID ?? '',
  // ⚠️ Recomendado: usar JSON para simplificar el parsing.
  scFormat: process.env.SC_FORMAT ?? 'JSON',
  scUserAgent: process.env.SC_USER_AGENT ?? 'DYSHOPNOW/dys-api-fsc',
  scHttpTimeoutMs: parsePositiveInteger(process.env.SC_HTTP_TIMEOUT_MS, 20_000),
  scDocumentTimeoutMs: parsePositiveInteger(process.env.SC_DOCUMENT_TIMEOUT_MS, 120_000),

  logLevel: process.env.LOG_LEVEL ?? 'info'
};

if (!env.scUserId || !env.scApiKey) {
  // En Cloud Run igual se verá en logs
  // y es mejor morir temprano que fallar en runtime.
  // En local también te avisará al levantar.
  console.error('❌ Faltan variables de entorno: SC_USER_ID o SC_API_KEY');
}

if (!env.scGscFacilityId) {
  console.error('❌ Falta variable de entorno requerida para stock: SC_GSC_FACILITY_ID');
}
