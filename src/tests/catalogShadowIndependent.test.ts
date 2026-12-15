import test from 'node:test';
import assert from 'node:assert/strict';
import * as sc from '../infrastructure/sellercenter/sellerCenterClient';
import { logger } from '../infrastructure/logger/logger';
import { ProductRepositorySellerCenter } from '../infrastructure/sellercenter/productRepositorySellerCenter';
import { PendingUnitsRepositorySellerCenter } from '../infrastructure/sellercenter/pendingUnitsRepositorySellerCenter';
import { GetPendingUnitsSnapshotUseCase } from '../application/use-cases/getPendingUnitsSnapshotUseCase';
import { ListProductsUseCase } from '../application/use-cases/listProductsUseCase';
import { ProductsV1Controller } from '../interfaces/http/controllers/productsV1Controller';

const originalGet = sc.httpGet;
const originalError = logger.error;
test.afterEach(() => {
  (sc as any).httpGet = originalGet;
  logger.error = originalError;
});

test('S2: truncated XML must not become a successful short page', async () => {
  (sc as any).httpGet = async () => ({ status: 200, body:
    '<SuccessResponse><Body><Products><Product><SellerSku>4098192746</SellerSku><ShopSku>155109315</ShopSku></Product>' });
  const res: any = {
    code: 200,
    status(code: number) { this.code = code; return this; },
    json(body: unknown) { this.body = body; return this; }
  };
  const controller = new ProductsV1Controller(new ListProductsUseCase(new ProductRepositorySellerCenter()));
  await controller.listProducts({ query: { offset: '0', limit: '500' }, method: 'GET', headers: {} } as any, res);
  assert.equal(res.code, 502);
  assert.equal('products' in res.body, false);
});

test('S3: every sellerSku must survive aggregation as integer units', async () => {
  (sc as any).httpGet = async (url: string) => ({ status: 200, body: JSON.stringify({
    SuccessResponse: { Body: new URL(url).searchParams.get('Action') === 'GetOrders'
      ? { Orders: { Order: [{ OrderId: '1' }] } }
      : { OrderItems: { OrderItem: [
          { OrderId: '1', OrderItemId: '1', Sku: 'constructor', Status: 'pending', Quantity: 2 },
          { OrderId: '1', OrderItemId: '2', Sku: '__proto__', Status: 'pending', Quantity: 3 }
        ] } }
    }
  }) });
  const repo = new PendingUnitsRepositorySellerCenter();
  const snapshot = await new GetPendingUnitsSnapshotUseCase(repo).execute(0);
  for (const sku of ['constructor', '__proto__']) {
    const perSku = await repo.getPendingUnitsBySku(sku);
    assert.equal(snapshot.units[sku], perSku.pendingUnits);
    assert.equal(Object.prototype.hasOwnProperty.call(snapshot.units, sku), true);
  }
});

test('S7: upstream error bodies must not leak customer or secret markers', async () => {
  const logs: unknown[] = [];
  logger.error = ((...args: unknown[]) => { logs.push(args); }) as any;
  (sc as any).httpGet = async () => ({ status: 500, body: 'customer@example.invalid fixture-secret' });
  await assert.rejects(new ProductRepositorySellerCenter().listProducts(0, 500));
  assert.equal(JSON.stringify(logs).includes('customer@example.invalid'), false);
  assert.equal(JSON.stringify(logs).includes('fixture-secret'), false);
});
