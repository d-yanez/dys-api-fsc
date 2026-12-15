import { Router } from 'express';
import { StockRepositorySellerCenter } from '../../../infrastructure/sellercenter/stockRepositorySellerCenter';
import { PendingUnitsRepositorySellerCenter } from '../../../infrastructure/sellercenter/pendingUnitsRepositorySellerCenter';
import { GetStockBySkuUseCase } from '../../../application/use-cases/getStockBySkuUseCase';
import { GetPendingUnitsBySkuUseCase } from '../../../application/use-cases/getPendingUnitsBySkuUseCase';
import { StockController, GetStockBySkuExecutor } from '../controllers/stockController';
import { PendingUnitsController, PendingUnitsExecutor } from '../controllers/pendingUnitsController';

export function createStockV1Router(
  executor?: GetStockBySkuExecutor,
  pendingUnitsExecutor?: PendingUnitsExecutor
): Router {
  const router = Router();

  const useCase = executor ?? new GetStockBySkuUseCase(new StockRepositorySellerCenter());
  const controller = new StockController(useCase);
  const pendingUnitsUseCase =
    pendingUnitsExecutor ??
    new GetPendingUnitsBySkuUseCase(new PendingUnitsRepositorySellerCenter());
  const pendingUnitsController = new PendingUnitsController(pendingUnitsUseCase);

  router.get('/:sku/pending-units', pendingUnitsController.getPendingUnits);
  router.get('/:sku', controller.getStockBySku);

  return router;
}

const stockV1Router = createStockV1Router();

export { stockV1Router };
