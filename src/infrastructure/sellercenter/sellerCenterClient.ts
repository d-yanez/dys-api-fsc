import crypto from 'crypto';
import https from 'https';
import { env } from '../config/env';
import { logger } from '../logger/logger';

function timestampPlus0000(): string {
  const d = new Date();
  const yyyy = d.getUTCFullYear();
  const MM = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  const ss = String(d.getUTCSeconds()).padStart(2, '0');
  return `${yyyy}-${MM}-${dd}T${hh}:${mm}:${ss}+0000`;
}

export interface BuildSignedUrlParams {
  [key: string]: string | number | boolean | undefined;
}

export function buildSignedUrl(params: BuildSignedUrlParams): { url: string } {
  const baseParams: Record<string, string> = {
    Format: env.scFormat,
    UserID: env.scUserId,
    Version: env.scVersion,
    Timestamp: timestampPlus0000()
  };

  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null) {
      baseParams[k] = String(v);
    }
  }

  const sorted = Object.keys(baseParams)
    .sort()
    .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(baseParams[k])}`)
    .join('&');

  const signature = crypto
    .createHmac('sha256', env.scApiKey)
    .update(sorted)
    .digest('hex');

  const unsignedUrl = `${env.scEndpoint}/?${sorted}`;
  const url = `${unsignedUrl}&Signature=${signature}`;

  if (process.env.DEBUG_SC_REQUESTS === 'true') {
    logger.info(
      {
        action: baseParams.Action,
        version: baseParams.Version,
        format: baseParams.Format,
      },
      '🔎 Seller Center request (unsigned)'
    );
  }

  return { url };
}

function stripSignature(url: string): string {
  return url.replace(/([?&])Signature=[^&]+&?/, '$1').replace(/[?&]$/, '');
}

export class SellerCenterRequestTimeoutError extends Error {
  constructor(public readonly timeoutMs: number) {
    super(`Seller Center request timed out after ${timeoutMs}ms`);
    this.name = 'SellerCenterRequestTimeoutError';
  }
}

const DEFAULT_SELLER_CENTER_TIMEOUT_MS = 20_000;

function resolveTimeoutMs(explicitTimeoutMs?: number): number {
  const candidate =
    explicitTimeoutMs !== undefined && explicitTimeoutMs > 0
      ? explicitTimeoutMs
      : env.scHttpTimeoutMs;
  if (Number.isFinite(candidate) && candidate > 0) {
    return candidate;
  }
  return DEFAULT_SELLER_CENTER_TIMEOUT_MS;
}

export async function httpGet(
  url: string,
  options?: { signal?: AbortSignal; timeoutMs?: number }
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    let u: URL;
    try {
      u = new URL(url);
    } catch {
      reject(new Error('Invalid Seller Center URL'));
      return;
    }
    const action = u.searchParams.get('Action');
    logger.debug({ action }, '🌐 Calling Seller Center GET');
    const timeoutMs = resolveTimeoutMs(options?.timeoutMs);
    let timeout: NodeJS.Timeout | undefined;
    const req = https.get(
      {
        protocol: u.protocol,
        hostname: u.hostname,
        path: u.pathname + u.search,
        signal: options?.signal,
        headers: {
          'User-Agent': env.scUserAgent
        }
      },
      (res) => {
        let data = '';
        res.on('data', (chunk) => (data += chunk));
        res.on('end', () => {
          if (timeout) clearTimeout(timeout);
          const status = res.statusCode ?? 0;
          if (status !== 200 && process.env.DEBUG_SC_REQUESTS === 'true') {
            logger.warn(
              { status, action },
              '⚠️ Seller Center non-200 response'
            );
          }
          resolve({ status, body: data });
        });
      }
    );

    req.on('error', (err) => {
      if (timeout) clearTimeout(timeout);
      logger.error({ errorType: err.name, action }, '❌ Error in httpGet to Seller Center');
      reject(err);
    });

    req.once('close', () => {
      if (timeout) clearTimeout(timeout);
    });

    timeout = setTimeout(() => {
      const error = new SellerCenterRequestTimeoutError(timeoutMs);
      req.destroy(error);
    }, timeoutMs);
  });
}

export async function httpPost(
  url: string,
  body?: string,
  extraHeaders?: Record<string, string>,
  options?: { signal?: AbortSignal; timeoutMs?: number }
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    let u: URL;
    try {
      u = new URL(url);
    } catch {
      reject(new Error('Invalid Seller Center URL'));
      return;
    }
    const action = u.searchParams.get('Action');
    logger.debug({ action }, '🌐 Calling Seller Center POST');
    const timeoutMs = resolveTimeoutMs(options?.timeoutMs);
    const requestBody = body ?? '';
    const headers: Record<string, string> = {
      'User-Agent': env.scUserAgent
    };

    if (requestBody.length > 0) {
      headers['Content-Type'] = 'application/xml';
      headers['Accept'] = 'application/xml';
      headers['Content-Length'] = String(Buffer.byteLength(requestBody));
    }

    if (extraHeaders) {
      for (const [key, value] of Object.entries(extraHeaders)) {
        headers[key] = value;
      }
    }

    let timeout: NodeJS.Timeout | undefined;
    const req = https.request(
      {
        method: 'POST',
        protocol: u.protocol,
        hostname: u.hostname,
        path: u.pathname + u.search,
        headers,
        signal: options?.signal,
      },
      (res) => {
        let data = '';
        res.on('data', (chunk) => (data += chunk));
        res.on('end', () => {
          if (timeout) clearTimeout(timeout);
          const status = res.statusCode ?? 0;
          if (status !== 200 && process.env.DEBUG_SC_REQUESTS === 'true') {
            logger.warn(
              { status, bodySnippet: data.slice(0, 300), url: stripSignature(url) },
              '⚠️ Seller Center non-200 response'
            );
          }
          resolve({ status, body: data });
        });
      }
    );

    req.on('error', (err) => {
      if (timeout) clearTimeout(timeout);
      logger.error({ errorType: err.name, action }, '❌ Error in httpPost to Seller Center');
      reject(err);
    });

    req.once('close', () => {
      if (timeout) clearTimeout(timeout);
    });

    timeout = setTimeout(() => {
      const error = new SellerCenterRequestTimeoutError(timeoutMs);
      req.destroy(error);
    }, timeoutMs);

    if (requestBody.length > 0) {
      req.write(requestBody);
    }
    req.end();
  });
}
