import { Router } from 'express';
import { StockRepositorySellerCenter } from '../../../infrastructure/sellercenter/stockRepositorySellerCenter';
import { PendingUnitsRepositorySellerCenter } from '../../../infrastructure/sellercenter/pendingUnitsRepositorySellerCenter';
import { GetStockBySkuUseCase } from '../../../application/use-cases/getStockBySkuUseCase';
import { GetPendingUnitsBySkuUseCase } from '../../../application/use-cases/getPendingUnitsBySkuUseCase';
import { GetPendingUnitsSnapshotUseCase } from '../../../application/use-cases/getPendingUnitsSnapshotUseCase';
import { StockController, GetStockBySkuExecutor } from '../controllers/stockController';
import { PendingUnitsController, PendingUnitsExecutor } from '../controllers/pendingUnitsController';
import {
  PendingUnitsSnapshotController,
  PendingUnitsSnapshotExecutor
} from '../controllers/pendingUnitsSnapshotController';
import { logger } from '../../../infrastructure/logger/logger';

export function createStockV1Router(
  executor?: GetStockBySkuExecutor,
  pendingUnitsExecutor?: PendingUnitsExecutor,
  pendingUnitsSnapshotExecutor?: PendingUnitsSnapshotExecutor
): Router {
  const router = Router();

  const useCase = executor ?? new GetStockBySkuUseCase(new StockRepositorySellerCenter());
  const controller = new StockController(useCase);
  const pendingUnitsUseCase =
    pendingUnitsExecutor ??
    new GetPendingUnitsBySkuUseCase(new PendingUnitsRepositorySellerCenter());
  const pendingUnitsController = new PendingUnitsController(pendingUnitsUseCase);
  const pendingUnitsSnapshotUseCase =
    pendingUnitsSnapshotExecutor ??
    new GetPendingUnitsSnapshotUseCase(new PendingUnitsRepositorySellerCenter(), {
      log: (event) =>
        logger.info(
          {
            endpoint: '/v1/stock/pending-units',
            ...event
          },
          '📊 Pending units snapshot'
        )
    });
  const pendingUnitsSnapshotController = new PendingUnitsSnapshotController(
    pendingUnitsSnapshotUseCase
  );

  router.get('/pending-units', pendingUnitsSnapshotController.getPendingUnitsSnapshot);
  router.get('/:sku/pending-units', pendingUnitsController.getPendingUnits);
  router.get('/:sku', controller.getStockBySku);

  return router;
}

const stockV1Router = createStockV1Router();

export { stockV1Router };
