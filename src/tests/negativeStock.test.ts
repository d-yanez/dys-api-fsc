import test from 'node:test';
import assert from 'node:assert/strict';
import { logger } from '../infrastructure/logger/logger';
import { StockRepositorySellerCenter } from '../infrastructure/sellercenter/stockRepositorySellerCenter';
import * as sellerCenterClient from '../infrastructure/sellercenter/sellerCenterClient';
import { StockController } from '../interfaces/http/controllers/stockController';

const SKU = '1901928641';
const mutableClient = sellerCenterClient as unknown as { httpGet: typeof sellerCenterClient.httpGet };
const mutableLogger = logger as unknown as { error: (...args: unknown[]) => void };
const originalHttpGet = mutableClient.httpGet;
const originalError = mutableLogger.error;

test.afterEach(() => {
  mutableClient.httpGet = originalHttpGet;
  mutableLogger.error = originalError;
});

function warehouse(facilityId: string, quantity: string): string {
  return `<Warehouse><SellerWarehouseId>W-${facilityId}</SellerWarehouseId><FacilityID>${facilityId}</FacilityID><SellerSku>${SKU}</SellerSku><Quantity>${quantity}</Quantity></Warehouse>`;
}

async function getStock(...warehouses: string[]) {
  mutableClient.httpGet = async () => ({
    status: 200,
    body: `<SuccessResponse><Body><Stocks><SellerWarehouses>${warehouses.join('')}</SellerWarehouses></Stocks></Body></SuccessResponse>`
  });
  const logs: Array<Record<string, unknown>> = [];
  mutableLogger.error = (fields: unknown) => {
    logs.push(fields as Record<string, unknown>);
  };
  const repository = new StockRepositorySellerCenter();
  const controller = new StockController({ execute: (sku: string) => repository.getStockBySku(sku) });
  const res = {
    statusCode: 200,
    body: null as unknown,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: unknown) {
      this.body = payload;
      return this;
    }
  };
  await controller.getStockBySku(
    { params: { sku: SKU }, method: 'GET', originalUrl: `/v1/stock/${SKU}`, headers: {} } as any,
    res as any
  );
  return { status: res.statusCode, body: res.body, logs };
}

test('GET /v1/stock/:sku answers 422 negative_stock with every warehouse and logs the quantities', async () => {
  const { status, body, logs } = await getStock(warehouse('FAC-1', '-3'), warehouse('FAC-2', '5'));

  const warehouses = [
    { sellerWarehouseId: 'W-FAC-1', facilityId: 'FAC-1', sellerSku: SKU, quantity: -3 },
    { sellerWarehouseId: 'W-FAC-2', facilityId: 'FAC-2', sellerSku: SKU, quantity: 5 }
  ];
  assert.equal(status, 422);
  assert.deepEqual(body, {
    error: 'Stock negativo en Falabella Seller Center',
    details: { code: 'negative_stock', sku: SKU, warehouses }
  });
  assert.equal(logs.length, 1);
  assert.equal(logs[0]?.fscErrorCode, 'negative_stock');
  assert.deepEqual(logs[0]?.warehouses, warehouses);
});

for (const [name, quantities] of [
  ['a negative fraction', ['-2.5']],
  ['a negative next to an unreadable quantity', ['-3', 'abc']]
] as Array<[string, string[]]>) {
  test(`GET /v1/stock/:sku keeps 502 for ${name}`, async () => {
    const { status, body, logs } = await getStock(
      ...quantities.map((quantity, index) => warehouse(`FAC-${index + 1}`, quantity))
    );
    assert.equal(status, 502);
    assert.deepEqual(body, { error: 'Error consultando Falabella Seller Center GetStock' });
    assert.equal(logs[0]?.fscErrorCode, 'invalid_stock_quantity');
  });
}
