import { Request, Response } from 'express';
import { logger } from '../../../infrastructure/logger/logger';
import { SellerCenterProductsError } from '../../../infrastructure/sellercenter/productRepositorySellerCenter';

const DEFAULT_OFFSET = 0;
const DEFAULT_LIMIT = 500;
const MAX_LIMIT = 500;

interface ProductsExecutor {
  execute(offset: number, limit: number): Promise<unknown>;
}

function parseIntegerQuery(raw: unknown): number | null {
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) {
    return null;
  }
  const value = Number(raw);
  return Number.isSafeInteger(value) ? value : null;
}

export class ProductsV1Controller {
  constructor(private readonly listProductsUseCase: ProductsExecutor) {}

  listProducts = async (req: Request, res: Response) => {
    const startedAt = Date.now();
    const rawOffset = req.query.offset;
    const rawLimit = req.query.limit;

    const offset =
      rawOffset === undefined ? DEFAULT_OFFSET : parseIntegerQuery(rawOffset);
    if (offset === null || offset < 0) {
      return this.badRequest(req, res, startedAt, 'invalid_offset', 'offset inválido');
    }

    const limit =
      rawLimit === undefined ? DEFAULT_LIMIT : parseIntegerQuery(rawLimit);
    if (limit === null || limit < 1 || limit > MAX_LIMIT) {
      return this.badRequest(req, res, startedAt, 'invalid_limit', 'limit inválido');
    }

    try {
      const result = (await this.listProductsUseCase.execute(offset, limit)) as {
        products?: unknown[];
      };

      logger.info(
        {
          endpoint: '/v1/products',
          method: req.method,
          requestId: req.headers['x-request-id'],
          offset,
          limit,
          productsRead: Array.isArray(result.products) ? result.products.length : 0,
          outcome: 'success',
          elapsedMs: Date.now() - startedAt
        },
        '✅ Products endpoint success'
      );

      return res.status(200).json(result);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      const isTimeout =
        (err instanceof Error && err.name === 'SellerCenterRequestTimeoutError') || false;

      logger.error(
        {
          endpoint: '/v1/products',
          method: req.method,
          requestId: req.headers['x-request-id'],
          offset,
          limit,
          outcome: 'error',
          errorType: err instanceof Error ? err.name : typeof err,
          errorCode:
            err instanceof SellerCenterProductsError
              ? err.code
              : isTimeout
                ? 'upstream_timeout'
                : undefined,
          elapsedMs: Date.now() - startedAt
        },
        '❌ Error in ProductsV1Controller.listProducts'
      );

      if (message === 'Invalid offset') {
        return this.badRequest(req, res, startedAt, 'invalid_offset', 'offset inválido');
      }
      if (message === 'Invalid limit') {
        return this.badRequest(req, res, startedAt, 'invalid_limit', 'limit inválido');
      }
      if (isTimeout) {
        return res.status(504).json({
          success: false,
          error: 'upstream_timeout',
          message: 'Seller Center request timed out'
        });
      }
      if (err instanceof SellerCenterProductsError) {
        return res.status(502).json({
          success: false,
          error: err.code,
          message: err.message
        });
      }
      return res.status(500).json({
        success: false,
        error: 'internal_error',
        message: 'Error interno consultando productos'
      });
    }
  };

  private badRequest(
    req: Request,
    res: Response,
    startedAt: number,
    error: string,
    message: string
  ) {
    logger.warn(
      {
        endpoint: '/v1/products',
        method: req.method,
        requestId: req.headers['x-request-id'],
        outcome: 'bad_request',
        errorCode: error,
        elapsedMs: Date.now() - startedAt
      },
      '⚠️ Invalid query in ProductsV1Controller.listProducts'
    );
    return res.status(400).json({ success: false, error, message });
  }
}

export type { ProductsExecutor };
