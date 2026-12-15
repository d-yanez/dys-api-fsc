import { Router } from 'express';
import { ProductRepositorySellerCenter } from '../../../infrastructure/sellercenter/productRepositorySellerCenter';
import { ListProductsUseCase } from '../../../application/use-cases/listProductsUseCase';
import { ProductsV1Controller, ProductsExecutor } from '../controllers/productsV1Controller';

export function createProductsV1Router(executor?: ProductsExecutor): Router {
  const router = Router();
  const useCase = executor ?? new ListProductsUseCase(new ProductRepositorySellerCenter());
  const controller = new ProductsV1Controller(useCase);

  router.get('/', controller.listProducts);

  return router;
}

const productsV1Router = createProductsV1Router();

export { productsV1Router };
