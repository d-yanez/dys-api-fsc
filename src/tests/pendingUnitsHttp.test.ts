import test from 'node:test';
import assert from 'node:assert/strict';
import { createStockV1Router } from '../interfaces/http/routes/stockV1Routes';
import { GetPendingUnitsBySkuUseCase } from '../application/use-cases/getPendingUnitsBySkuUseCase';
import { PendingUnitsRepository } from '../domain/stocks/pendingUnits';
import {
  SellerCenterPendingUnitsError
} from '../infrastructure/sellercenter/pendingUnitsRepositorySellerCenter';
import { SellerCenterRequestTimeoutError } from '../infrastructure/sellercenter/sellerCenterClient';

interface MockResponse {
  statusCode: number;
  body: unknown;
  status: (code: number) => MockResponse;
  json: (payload: unknown) => MockResponse;
}

function createMockResponse(): MockResponse {
  const res: MockResponse = {
    statusCode: 200,
    body: null,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: unknown) {
      this.body = payload;
      return this;
    }
  };

  return res;
}

function getPendingUnitsRouteHandler(executor: { execute: (sku: string) => Promise<unknown> }) {
  const router = createStockV1Router(undefined, executor as any);
  const stack = (router as any).stack as Array<any>;
  const layer = stack.find((entry) => entry.route?.path === '/:sku/pending-units');

  if (!layer) {
    throw new Error('Pending units route not found in router stack');
  }

  return layer.route.stack[0].handle as (req: any, res: any) => Promise<unknown>;
}

async function callPendingUnits(sku: string, executor: { execute: (sku: string) => Promise<unknown> }) {
  const handler = getPendingUnitsRouteHandler(executor);
  const req = {
    params: { sku },
    method: 'GET',
    originalUrl: `/v1/stock/${sku}/pending-units`,
    headers: {}
  };
  const res = createMockResponse();

  await handler(req, res as any);

  return res;
}

test('GetPendingUnitsBySkuUseCase returns the complete pending-units contract', async () => {
  const repository: PendingUnitsRepository = {
    async getPendingUnitsBySku(sku) {
      return {
        sellerSku: sku,
        pendingUnits: 3,
        items: [
          { orderId: '1001', orderItemId: '9001', quantity: 2 },
          { orderId: '1002', orderItemId: '9002', quantity: 1 }
        ],
        scannedOrders: 2
      };
    }
  };

  const useCase = new GetPendingUnitsBySkuUseCase(repository);
  const before = Date.now();
  const result = await useCase.execute('1901928641');
  const after = Date.now();

  assert.equal(result.success, true);
  assert.equal(result.sellerSku, '1901928641');
  assert.equal(result.pendingUnits, 3);
  assert.equal(result.scannedOrders, 2);
  assert.equal(result.complete, true);
  assert.deepEqual(result.items, [
    { orderId: '1001', orderItemId: '9001', quantity: 2 },
    { orderId: '1002', orderItemId: '9002', quantity: 1 }
  ]);
  const readAtMs = Date.parse(result.readAt);
  assert.equal(Number.isNaN(readAtMs), false);
  assert.ok(readAtMs >= before && readAtMs <= after);
});

test('GetPendingUnitsBySkuUseCase validates the sku like GET /v1/stock/:sku', async () => {
  const repository: PendingUnitsRepository = {
    async getPendingUnitsBySku() {
      throw new Error('should not be called');
    }
  };

  const useCase = new GetPendingUnitsBySkuUseCase(repository);

  await assert.rejects(async () => useCase.execute('sku-abc'), {
    message: 'Invalid sku'
  });
});

test('GET /v1/stock/:sku/pending-units returns 200 with the exact contract', async () => {
  const res = await callPendingUnits('1901928641', {
    async execute(sku: string) {
      return {
        success: true,
        sellerSku: sku,
        pendingUnits: 2,
        items: [{ orderId: '1001', orderItemId: '9001', quantity: 2 }],
        scannedOrders: 1,
        complete: true,
        readAt: '2026-12-15T10:00:00.000Z'
      };
    }
  });

  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, {
    success: true,
    sellerSku: '1901928641',
    pendingUnits: 2,
    items: [{ orderId: '1001', orderItemId: '9001', quantity: 2 }],
    scannedOrders: 1,
    complete: true,
    readAt: '2026-12-15T10:00:00.000Z'
  });
});

test('GET /v1/stock/:sku/pending-units returns 400 for an invalid sku', async () => {
  const res = await callPendingUnits('abc', {
    async execute() {
      throw new Error('Invalid sku');
    }
  });

  assert.equal(res.statusCode, 400);
  assert.deepEqual(res.body, {
    success: false,
    error: 'invalid_sku',
    message: 'sku inválido'
  });
});

test('GET /v1/stock/:sku/pending-units maps timeout to 504 without a number', async () => {
  const res = await callPendingUnits('1901928641', {
    async execute() {
      throw new SellerCenterRequestTimeoutError(20);
    }
  });

  assert.equal(res.statusCode, 504);
  assert.deepEqual(res.body, {
    success: false,
    error: 'upstream_timeout',
    message: 'Seller Center request timed out'
  });
  assert.equal('pendingUnits' in (res.body as Record<string, unknown>), false);
});

test('GET /v1/stock/:sku/pending-units maps upstream failure to 502 without a number', async () => {
  const res = await callPendingUnits('1901928641', {
    async execute() {
      throw new SellerCenterPendingUnitsError(
        'Seller Center GetOrders HTTP 500',
        'upstream_error',
        'GetOrders',
        500
      );
    }
  });

  assert.equal(res.statusCode, 502);
  assert.deepEqual(res.body, {
    success: false,
    error: 'upstream_error',
    message: 'Seller Center GetOrders HTTP 500'
  });
});

test('GET /v1/stock/:sku/pending-units maps invalid item quantity to 502 without a number', async () => {
  const res = await callPendingUnits('1901928641', {
    async execute() {
      throw new SellerCenterPendingUnitsError(
        'Invalid pending item quantity: missing',
        'invalid_quantity',
        'GetOrderItems'
      );
    }
  });

  assert.equal(res.statusCode, 502);
  assert.deepEqual(res.body, {
    success: false,
    error: 'invalid_quantity',
    message: 'Invalid pending item quantity: missing'
  });
});

test('GET /v1/stock/:sku/pending-units maps an item without SellerSku to 502 without a number', async () => {
  const res = await callPendingUnits('1901928641', {
    async execute() {
      throw new SellerCenterPendingUnitsError(
        'Pending item is missing SellerSku',
        'invalid_item',
        'map'
      );
    }
  });

  assert.equal(res.statusCode, 502);
  assert.deepEqual(res.body, {
    success: false,
    error: 'invalid_item',
    message: 'Pending item is missing SellerSku'
  });
});

test('GET /v1/stock/:sku/pending-units maps incomplete pagination to 502 without a number', async () => {
  const res = await callPendingUnits('1901928641', {
    async execute() {
      throw new SellerCenterPendingUnitsError(
        'Pending units scan incomplete: max pages exceeded',
        'incomplete_pagination',
        'GetOrders'
      );
    }
  });

  assert.equal(res.statusCode, 502);
  assert.deepEqual(res.body, {
    success: false,
    error: 'incomplete_pagination',
    message: 'Pending units scan incomplete: max pages exceeded'
  });
});

test('GET /v1/stock/:sku/pending-units maps unexpected errors to 500 without a number', async () => {
  const res = await callPendingUnits('1901928641', {
    async execute() {
      throw new Error('unexpected');
    }
  });

  assert.equal(res.statusCode, 500);
  assert.deepEqual(res.body, {
    success: false,
    error: 'internal_error',
    message: 'Error interno consultando unidades pendientes'
  });
});
