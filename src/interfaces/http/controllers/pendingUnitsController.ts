import { Request, Response } from 'express';
import { logger } from '../../../infrastructure/logger/logger';
import { SellerCenterPendingUnitsError } from '../../../infrastructure/sellercenter/pendingUnitsRepositorySellerCenter';

interface PendingUnitsExecutor {
  execute(sku: string): Promise<unknown>;
}

export class PendingUnitsController {
  constructor(private readonly getPendingUnitsBySkuUseCase: PendingUnitsExecutor) {}

  getPendingUnits = async (req: Request, res: Response) => {
    const { sku } = req.params;
    const startedAt = Date.now();

    try {
      const result = await this.getPendingUnitsBySkuUseCase.execute(sku);

      logger.info(
        {
          endpoint: '/v1/stock/:sku/pending-units',
          method: req.method,
          requestId: req.headers['x-request-id'],
          sku,
          outcome: 'success',
          elapsedMs: Date.now() - startedAt
        },
        '✅ Pending units endpoint success'
      );

      return res.status(200).json(result);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      const isTimeout =
        (err instanceof Error && err.name === 'SellerCenterRequestTimeoutError') || false;

      logger.error(
        {
          endpoint: '/v1/stock/:sku/pending-units',
          method: req.method,
          url: req.originalUrl,
          requestId: req.headers['x-request-id'],
          sku,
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
        '❌ Error in PendingUnitsController.getPendingUnits'
      );

      if (message === 'Invalid sku') {
        return res.status(400).json({
          success: false,
          error: 'invalid_sku',
          message: 'sku inválido'
        });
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
}

export type { PendingUnitsExecutor };
