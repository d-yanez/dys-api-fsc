import test from 'node:test';
import assert from 'node:assert/strict';
import { createStockV1Router } from '../interfaces/http/routes/stockV1Routes';
import {
  GetPendingUnitsSnapshotUseCase,
  PendingUnitsSnapshotLogEvent
} from '../application/use-cases/getPendingUnitsSnapshotUseCase';
import { PendingUnitsRepositorySellerCenter } from '../infrastructure/sellercenter/pendingUnitsRepositorySellerCenter';
import { SellerCenterPendingUnitsError } from '../infrastructure/sellercenter/pendingUnitsRepositorySellerCenter';
import { SellerCenterRequestTimeoutError } from '../infrastructure/sellercenter/sellerCenterClient';
import * as sellerCenterClient from '../infrastructure/sellercenter/sellerCenterClient';

const originalHttpGet = sellerCenterClient.httpGet;

test.afterEach(() => {
  (sellerCenterClient as unknown as { httpGet: typeof sellerCenterClient.httpGet }).httpGet =
    originalHttpGet;
});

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

function getSnapshotRouteHandler(executor: { execute: (maxAgeSeconds: number) => Promise<unknown> }) {
  const router = createStockV1Router(undefined, undefined, executor as any);
  const stack = (router as any).stack as Array<any>;
  const layer = stack.find((entry) => entry.route?.path === '/pending-units');
  if (!layer) {
    throw new Error('Pending units snapshot route not found in router stack');
  }
  return layer.route.stack[0].handle as (req: any, res: any) => Promise<unknown>;
}

async function callSnapshot(
  query: Record<string, unknown>,
  executor: { execute: (maxAgeSeconds: number) => Promise<unknown> }
) {
  const handler = getSnapshotRouteHandler(executor);
  const req = {
    query,
    params: {},
    method: 'GET',
    originalUrl: '/v1/stock/pending-units',
    headers: {}
  };
  const res = createMockResponse();
  await handler(req, res as any);
  return res;
}

function stubHttpGet(
  stub: (
    url: string,
    options?: { signal?: AbortSignal; timeoutMs?: number }
  ) => Promise<{ status: number; body: string }>
): void {
  (sellerCenterClient as unknown as { httpGet: typeof sellerCenterClient.httpGet }).httpGet = stub;
}

function isAction(url: string, action: string): boolean {
  return new URL(url).searchParams.get('Action') === action;
}

function ordersXml(orderIds: string[]): string {
  const orders = orderIds
    .map(
      (orderId) => `<Order><OrderId>${orderId}</OrderId><Statuses><Status>pending</Status></Statuses></Order>`
    )
    .join('');
  return `<?xml version="1.0" encoding="UTF-8"?>
<SuccessResponse>
  <Body>
    <Orders>${orders}</Orders>
  </Body>
</SuccessResponse>`;
}

interface ItemXmlInput {
  orderItemId: string;
  orderId?: string;
  sellerSku?: string;
  status?: string;
  quantityXml?: string;
}

function itemsXml(items: ItemXmlInput[]): string {
  const nodes = items
    .map((item) => {
      const orderIdXml = item.orderId ? `<OrderId>${item.orderId}</OrderId>` : '';
      const sellerSkuXml = item.sellerSku !== undefined ? `<Sku>${item.sellerSku}</Sku>` : '';
      const statusXml = item.status !== undefined ? `<Status>${item.status}</Status>` : '';
      const quantityXml =
        item.quantityXml !== undefined ? item.quantityXml : '<Quantity>1</Quantity>';
      return `<OrderItem>
        <OrderItemId>${item.orderItemId}</OrderItemId>
        ${orderIdXml}
        ${sellerSkuXml}
        ${statusXml}
        ${quantityXml}
      </OrderItem>`;
    })
    .join('');
  return `<?xml version="1.0" encoding="UTF-8"?>
<SuccessResponse>
  <Body>
    <OrderItems>${nodes}</OrderItems>
  </Body>
</SuccessResponse>`;
}

test('GetPendingUnitsSnapshotUseCase returns the exact snapshot contract with only SKUs > 0', async () => {
  let scans = 0;
  const logs: PendingUnitsSnapshotLogEvent[] = [];
  const useCase = new GetPendingUnitsSnapshotUseCase(
    {
      async getAllPendingUnits() {
        scans += 1;
        return { units: { '4098192746': 2, '1543210283': 3, '1111111111': 0 }, scannedOrders: 33 };
      }
    },
    { now: () => Date.parse('2026-12-15T10:00:00.000Z'), log: (event) => logs.push(event) }
  );

  const result = await useCase.execute(0);

  assert.equal(scans, 1);
  assert.deepEqual(result, {
    success: true,
    complete: true,
    readAt: '2026-12-15T10:00:00.000Z',
    scannedOrders: 33,
    units: { '4098192746': 2, '1543210283': 3 }
  });
  assert.equal(logs.length, 1);
  assert.equal(logs[0].cacheHit, false);
  assert.equal(logs[0].snapshotAgeMs, 0);
  assert.equal(logs[0].scannedOrders, 33);
  assert.equal(logs[0].skusWithPendingUnits, 2);
  assert.equal(logs[0].totalPendingUnits, 5);
  assert.equal(typeof logs[0].elapsedMs, 'number');
});

test('GetPendingUnitsSnapshotUseCase rejects maxAgeSeconds outside integer 0..300', async () => {
  let called = false;
  const useCase = new GetPendingUnitsSnapshotUseCase({
    async getAllPendingUnits() {
      called = true;
      return { units: {}, scannedOrders: 0 };
    }
  });

  for (const invalid of [-1, 301, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    await assert.rejects(async () => useCase.execute(invalid), {
      message: 'Invalid maxAgeSeconds'
    });
  }
  assert.equal(called, false);
});

test('GetPendingUnitsSnapshotUseCase shares one in-flight scan between concurrent callers', async () => {
  let scans = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const useCase = new GetPendingUnitsSnapshotUseCase(
    {
      async getAllPendingUnits() {
        scans += 1;
        await gate;
        return { units: { '4098192746': 2 }, scannedOrders: 33 };
      }
    },
    { now: () => Date.parse('2026-12-15T10:00:00.000Z') }
  );

  const first = useCase.execute(0);
  const second = useCase.execute(0);
  release();
  const [firstResult, secondResult] = await Promise.all([first, second]);

  assert.equal(scans, 1);
  assert.deepEqual(firstResult, secondResult);
  assert.equal(firstResult.complete, true);
  assert.equal(firstResult.scannedOrders, 33);
});

test('GetPendingUnitsSnapshotUseCase caches successful snapshots while age <= maxAgeSeconds', async () => {
  let scans = 0;
  let now = Date.parse('2026-12-15T10:00:00.000Z');
  const logs: PendingUnitsSnapshotLogEvent[] = [];
  const useCase = new GetPendingUnitsSnapshotUseCase(
    {
      async getAllPendingUnits() {
        scans += 1;
        return { units: { '4098192746': scans }, scannedOrders: 33 };
      }
    },
    { now: () => now, log: (event) => logs.push(event) }
  );

  const fresh = await useCase.execute(0);
  assert.equal(scans, 1);

  now += 1000;
  const cached = await useCase.execute(5);
  assert.equal(scans, 1);
  assert.deepEqual(cached, fresh);

  now += 179_000;
  const boundary = await useCase.execute(180);
  assert.equal(scans, 1);
  assert.deepEqual(boundary, fresh);

  now += 1;
  const refreshed = await useCase.execute(180);
  assert.equal(scans, 2);
  assert.equal(refreshed.units['4098192746'], 2);
  assert.equal(refreshed.readAt, new Date(now).toISOString());

  const ageLogs = logs.map((event) => ({ cacheHit: event.cacheHit, age: event.snapshotAgeMs }));
  assert.deepEqual(ageLogs, [
    { cacheHit: false, age: 0 },
    { cacheHit: true, age: 1000 },
    { cacheHit: true, age: 180000 },
    { cacheHit: false, age: 0 }
  ]);
});

test('GetPendingUnitsSnapshotUseCase never caches failures and rejects every waiter', async () => {
  let scans = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const expectedError = new SellerCenterPendingUnitsError(
    'Seller Center GetOrders HTTP 500',
    'upstream_error',
    'GetOrders',
    500
  );
  const useCase = new GetPendingUnitsSnapshotUseCase(
    {
      async getAllPendingUnits() {
        scans += 1;
        if (scans === 1) {
          await gate;
          throw expectedError;
        }
        return { units: { '4098192746': 2 }, scannedOrders: 33 };
      }
    },
    { now: () => Date.parse('2026-12-15T10:00:00.000Z') }
  );

  const first = useCase.execute(180);
  const second = useCase.execute(180);
  release();

  await assert.rejects(async () => first, (err: unknown) => err === expectedError);
  await assert.rejects(async () => second, (err: unknown) => err === expectedError);
  assert.equal(scans, 1);

  const recovered = await useCase.execute(180);
  assert.equal(scans, 2);
  assert.deepEqual(recovered.units, { '4098192746': 2 });
});

test('GET /v1/stock/pending-units returns the exact contract and defaults maxAgeSeconds to 0', async () => {
  const calls: number[] = [];
  const res = await callSnapshot(
    {},
    {
      async execute(maxAgeSeconds) {
        calls.push(maxAgeSeconds);
        return {
          success: true,
          complete: true,
          readAt: '2026-12-15T10:00:00.000Z',
          scannedOrders: 33,
          units: { '4098192746': 2, '1543210283': 3 }
        };
      }
    }
  );

  assert.deepEqual(calls, [0]);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, {
    success: true,
    complete: true,
    readAt: '2026-12-15T10:00:00.000Z',
    scannedOrders: 33,
    units: { '4098192746': 2, '1543210283': 3 }
  });
});

test('GET /v1/stock/pending-units forwards maxAgeSeconds', async () => {
  const calls: number[] = [];
  const res = await callSnapshot(
    { maxAgeSeconds: '180' },
    {
      async execute(maxAgeSeconds) {
        calls.push(maxAgeSeconds);
        return {
          success: true,
          complete: true,
          readAt: '2026-12-15T10:00:00.000Z',
          scannedOrders: 33,
          units: {}
        };
      }
    }
  );

  assert.deepEqual(calls, [180]);
  assert.equal(res.statusCode, 200);
});

const invalidMaxAgeQueries: Array<{ name: string; query: Record<string, unknown> }> = [
  { name: 'negative', query: { maxAgeSeconds: '-1' } },
  { name: 'above 300', query: { maxAgeSeconds: '301' } },
  { name: 'fractional', query: { maxAgeSeconds: '1.5' } },
  { name: 'non-numeric', query: { maxAgeSeconds: 'abc' } },
  { name: 'empty', query: { maxAgeSeconds: '' } },
  { name: 'repeated', query: { maxAgeSeconds: ['0', '10'] } }
];

for (const invalidCase of invalidMaxAgeQueries) {
  test(`GET /v1/stock/pending-units returns 400 for ${invalidCase.name} maxAgeSeconds`, async () => {
    let called = false;
    const res = await callSnapshot(invalidCase.query, {
      async execute() {
        called = true;
        return {
          success: true,
          complete: true,
          readAt: '2026-12-15T10:00:00.000Z',
          scannedOrders: 0,
          units: {}
        };
      }
    });

    assert.equal(called, false);
    assert.equal(res.statusCode, 400);
    assert.equal((res.body as any).success, false);
  });
}

test('GET /v1/stock/pending-units maps upstream failures to 502 without units', async () => {
  const res = await callSnapshot(
    {},
    {
      async execute() {
        throw new SellerCenterPendingUnitsError(
          'Seller Center GetOrders HTTP 500',
          'upstream_error',
          'GetOrders',
          500
        );
      }
    }
  );

  assert.equal(res.statusCode, 502);
  assert.deepEqual(res.body, {
    success: false,
    error: 'upstream_error',
    message: 'Seller Center GetOrders HTTP 500'
  });
});

test('GET /v1/stock/pending-units maps timeouts to 504 without units', async () => {
  const res = await callSnapshot(
    {},
    {
      async execute() {
        throw new SellerCenterRequestTimeoutError(20);
      }
    }
  );

  assert.equal(res.statusCode, 504);
  assert.deepEqual(res.body, {
    success: false,
    error: 'upstream_timeout',
    message: 'Seller Center request timed out'
  });
});

test('GET /v1/stock/pending-units maps unexpected errors to 500 without units', async () => {
  const res = await callSnapshot(
    {},
    {
      async execute() {
        throw new Error('unexpected');
      }
    }
  );

  assert.equal(res.statusCode, 500);
  assert.deepEqual(res.body, {
    success: false,
    error: 'internal_error',
    message: 'Error interno consultando unidades pendientes'
  });
});

test('GET /v1/stock/pending-units is registered before GET /v1/stock/:sku', () => {
  const router = createStockV1Router();
  const stack = (router as any).stack as Array<any>;
  const paths = stack.map((entry) => entry.route?.path);
  const snapshotIndex = paths.indexOf('/pending-units');
  const skuIndex = paths.indexOf('/:sku');
  assert.ok(snapshotIndex >= 0, 'snapshot route must exist');
  assert.ok(snapshotIndex < skuIndex, 'snapshot route must not be shadowed by /:sku');
});

test('PendingUnitsRepositorySellerCenter aggregates ONE full pending scan across all SKUs', async () => {
  const actions: string[] = [];
  stubHttpGet(async (url) => {
    actions.push(new URL(url).searchParams.get('Action') ?? '');
    if (isAction(url, 'GetOrders')) {
      return { status: 200, body: ordersXml(['1001', '1002']) };
    }
    if (isAction(url, 'GetMultipleOrderItems')) {
      return {
        status: 200,
        body: itemsXml([
          { orderItemId: '9001', orderId: '1001', sellerSku: '4098192746', status: 'pending', quantityXml: '<Quantity>2</Quantity>' },
          { orderItemId: '9002', orderId: '1001', sellerSku: '1543210283', status: 'pending', quantityXml: '<Quantity>3</Quantity>' },
          { orderItemId: '9003', orderId: '1002', sellerSku: '4098192746', status: 'pending', quantityXml: '<Quantity>1</Quantity>' },
          { orderItemId: '9004', orderId: '1002', sellerSku: '4098192746', status: 'shipped', quantityXml: '<Quantity>9</Quantity>' }
        ])
      };
    }
    throw new Error(`Unexpected action for url ${url}`);
  });

  const repository = new PendingUnitsRepositorySellerCenter({ pageSize: 10 });
  const snapshot = await repository.getAllPendingUnits();

  assert.deepEqual(snapshot, {
    units: { '4098192746': 3, '1543210283': 3 },
    scannedOrders: 2
  });
  assert.deepEqual(actions, ['GetOrders', 'GetMultipleOrderItems']);
});

test('PendingUnitsRepositorySellerCenter full scan keeps the per-SKU fail-closed rules', async () => {
  stubHttpGet(async (url) => {
    if (isAction(url, 'GetOrders')) {
      return { status: 200, body: ordersXml(['1001']) };
    }
    if (isAction(url, 'GetMultipleOrderItems')) {
      return {
        status: 200,
        body: itemsXml([
          { orderItemId: '9001', orderId: '1001', sellerSku: '4098192746', status: 'pending', quantityXml: '<Quantity>null</Quantity>' }
        ])
      };
    }
    throw new Error(`Unexpected action for url ${url}`);
  });

  const repository = new PendingUnitsRepositorySellerCenter({ pageSize: 10 });
  await assert.rejects(
    async () => repository.getAllPendingUnits(),
    (err: unknown) => {
      assert.ok(err instanceof SellerCenterPendingUnitsError);
      assert.equal(err.code, 'invalid_quantity');
      return true;
    }
  );
});

test('PendingUnitsRepositorySellerCenter full scan fails closed on an item without Sku', async () => {
  stubHttpGet(async (url) => {
    if (isAction(url, 'GetOrders')) {
      return { status: 200, body: ordersXml(['1001']) };
    }
    if (isAction(url, 'GetMultipleOrderItems')) {
      return {
        status: 200,
        body: itemsXml([
          { orderItemId: '9001', orderId: '1001', status: 'pending', quantityXml: '<Quantity>1</Quantity>' }
        ])
      };
    }
    throw new Error(`Unexpected action for url ${url}`);
  });

  const repository = new PendingUnitsRepositorySellerCenter({ pageSize: 10 });
  await assert.rejects(
    async () => repository.getAllPendingUnits(),
    (err: unknown) => {
      assert.ok(err instanceof SellerCenterPendingUnitsError);
      assert.equal(err.code, 'invalid_item');
      return true;
    }
  );
});

test('PendingUnitsRepositorySellerCenter full scan fails closed when GetOrders fails upstream', async () => {
  stubHttpGet(async () => ({ status: 500, body: '<html>failure</html>' }));

  const repository = new PendingUnitsRepositorySellerCenter({ pageSize: 10 });
  await assert.rejects(
    async () => repository.getAllPendingUnits(),
    (err: unknown) => {
      assert.ok(err instanceof SellerCenterPendingUnitsError);
      assert.equal(err.code, 'upstream_error');
      return true;
    }
  );
});

test('PendingUnitsRepositorySellerCenter per-SKU scan stays identical to the full scan filtering', async () => {
  stubHttpGet(async (url) => {
    if (isAction(url, 'GetOrders')) {
      return { status: 200, body: ordersXml(['1001', '1002']) };
    }
    if (isAction(url, 'GetMultipleOrderItems')) {
      return {
        status: 200,
        body: itemsXml([
          { orderItemId: '9001', orderId: '1001', sellerSku: '4098192746', status: 'pending', quantityXml: '<Quantity>2</Quantity>' },
          { orderItemId: '9002', orderId: '1001', sellerSku: '1543210283', status: 'pending', quantityXml: '<Quantity>3</Quantity>' },
          { orderItemId: '9003', orderId: '1002', sellerSku: '4098192746', status: 'pending', quantityXml: '' }
        ])
      };
    }
    throw new Error(`Unexpected action for url ${url}`);
  });

  const repository = new PendingUnitsRepositorySellerCenter({ pageSize: 10 });
  const perSku = await repository.getPendingUnitsBySku('4098192746');

  assert.deepEqual(perSku, {
    sellerSku: '4098192746',
    pendingUnits: 3,
    items: [
      { orderId: '1001', orderItemId: '9001', quantity: 2 },
      { orderId: '1002', orderItemId: '9003', quantity: 1 }
    ],
    scannedOrders: 2
  });
});

test('GET /v1/stock/pending-units serializes prototype-named SKUs as own JSON properties', async () => {
  stubHttpGet(async (url) => ({
    status: 200,
    body: JSON.stringify({
      SuccessResponse: {
        Body: isAction(url, 'GetOrders')
          ? { Orders: { Order: [{ OrderId: '1' }] } }
          : {
              OrderItems: {
                OrderItem: [
                  { OrderId: '1', OrderItemId: '1', Sku: 'constructor', Status: 'pending', Quantity: 2 },
                  { OrderId: '1', OrderItemId: '2', Sku: '__proto__', Status: 'pending', Quantity: 3 }
                ]
              }
            }
      }
    })
  }));

  const repository = new PendingUnitsRepositorySellerCenter();
  const res = await callSnapshot({}, new GetPendingUnitsSnapshotUseCase(repository));

  assert.equal(res.statusCode, 200);
  const json = JSON.stringify(res.body);
  assert.equal(json.includes('"constructor":2'), true);
  assert.equal(json.includes('"__proto__":3'), true);
  const parsed = JSON.parse(json);
  assert.equal(Object.prototype.hasOwnProperty.call(parsed.units, 'constructor'), true);
  assert.equal(Object.prototype.hasOwnProperty.call(parsed.units, '__proto__'), true);
  assert.equal(parsed.units['__proto__'], 3);
});
