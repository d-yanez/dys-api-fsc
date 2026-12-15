import { Request, Response } from 'express';
import { logger } from '../../../infrastructure/logger/logger';
import { SellerCenterPendingUnitsError } from '../../../infrastructure/sellercenter/pendingUnitsRepositorySellerCenter';

interface PendingUnitsSnapshotExecutor {
  execute(maxAgeSeconds: number): Promise<unknown>;
}

export class PendingUnitsSnapshotController {
  constructor(private readonly getPendingUnitsSnapshotUseCase: PendingUnitsSnapshotExecutor) {}

  getPendingUnitsSnapshot = async (req: Request, res: Response) => {
    const startedAt = Date.now();
    const rawMaxAge = req.query.maxAgeSeconds;
    let maxAgeSeconds = 0;

    if (rawMaxAge !== undefined) {
      if (typeof rawMaxAge !== 'string' || !/^\d+$/.test(rawMaxAge)) {
        return this.badRequest(req, res, startedAt);
      }
      maxAgeSeconds = Number(rawMaxAge);
      if (!Number.isSafeInteger(maxAgeSeconds) || maxAgeSeconds > 300) {
        return this.badRequest(req, res, startedAt);
      }
    }

    try {
      const result = (await this.getPendingUnitsSnapshotUseCase.execute(maxAgeSeconds)) as {
        scannedOrders?: number;
        units?: Record<string, number>;
      };
      const units = result.units ?? {};

      logger.info(
        {
          endpoint: '/v1/stock/pending-units',
          method: req.method,
          requestId: req.headers['x-request-id'],
          outcome: 'success',
          scannedOrders: typeof result.scannedOrders === 'number' ? result.scannedOrders : 0,
          skusWithPendingUnits: Object.keys(units).length,
          elapsedMs: Date.now() - startedAt
        },
        '✅ Pending units snapshot endpoint success'
      );

      return res.status(200).json(result);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      const isTimeout =
        (err instanceof Error && err.name === 'SellerCenterRequestTimeoutError') || false;

      logger.error(
        {
          endpoint: '/v1/stock/pending-units',
          method: req.method,
          requestId: req.headers['x-request-id'],
          outcome: 'error',
          errorType: err instanceof Error ? err.name : typeof err,
          errorCode:
            err instanceof SellerCenterPendingUnitsError
              ? err.code
              : isTimeout
                ? 'upstream_timeout'
                : undefined,
          elapsedMs: Date.now() - startedAt
        },
        '❌ Error in PendingUnitsSnapshotController.getPendingUnitsSnapshot'
      );

      if (message === 'Invalid maxAgeSeconds') {
        return this.badRequest(req, res, startedAt);
      }
      if (isTimeout) {
        return res.status(504).json({
          success: false,
          error: 'upstream_timeout',
          message: 'Seller Center request timed out'
        });
      }
      if (err instanceof SellerCenterPendingUnitsError) {
        return res.status(502).json({
          success: false,
          error: err.code,
          message: err.message
        });
      }
      return res.status(500).json({
        success: false,
        error: 'internal_error',
        message: 'Error interno consultando unidades pendientes'
      });
    }
  };

  private badRequest(req: Request, res: Response, startedAt: number) {
    logger.warn(
      {
        endpoint: '/v1/stock/pending-units',
        method: req.method,
        requestId: req.headers['x-request-id'],
        outcome: 'bad_request',
        errorCode: 'invalid_max_age_seconds',
        elapsedMs: Date.now() - startedAt
      },
      '⚠️ Invalid maxAgeSeconds in PendingUnitsSnapshotController'
    );
    return res.status(400).json({
      success: false,
      error: 'invalid_max_age_seconds',
      message: 'maxAgeSeconds inválido'
    });
  }
}

export type { PendingUnitsSnapshotExecutor };
