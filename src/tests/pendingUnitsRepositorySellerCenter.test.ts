import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PendingUnitsRepositorySellerCenter,
  SellerCenterPendingUnitsError
} from '../infrastructure/sellercenter/pendingUnitsRepositorySellerCenter';
import * as sellerCenterClient from '../infrastructure/sellercenter/sellerCenterClient';

const originalHttpGet = sellerCenterClient.httpGet;

test.afterEach(() => {
  (sellerCenterClient as unknown as { httpGet: typeof sellerCenterClient.httpGet }).httpGet =
    originalHttpGet;
});

interface StubResponse {
  status: number;
  body: string;
}

type HttpGetStub = (
  url: string,
  options?: { signal?: AbortSignal; timeoutMs?: number }
) => Promise<StubResponse>;

function stubHttpGet(stub: HttpGetStub): void {
  (sellerCenterClient as unknown as { httpGet: typeof sellerCenterClient.httpGet }).httpGet = stub;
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

function emptyOrdersXml(): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<SuccessResponse>
  <Head><ResponseType>Orders</ResponseType></Head>
  <Body><Orders></Orders></Body>
</SuccessResponse>`;
}

function errorXml(action: string, errorCode: string, message: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<ErrorResponse>
  <Head>
    <RequestAction>${action}</RequestAction>
    <ErrorType>Sender</ErrorType>
    <ErrorCode>${errorCode}</ErrorCode>
    <ErrorMessage>${message}</ErrorMessage>
  </Head>
  <Body/>
</ErrorResponse>`;
}

interface ItemXmlInput {
  orderItemId: string;
  orderId?: string;
  sellerSku?: string;
  sku?: string;
  status?: string;
  quantityXml?: string;
}

function itemsXml(items: ItemXmlInput[]): string {
  const nodes = items
    .map((item) => {
      const orderIdXml = item.orderId ? `<OrderId>${item.orderId}</OrderId>` : '';
      const sellerSkuXml =
        item.sellerSku !== undefined ? `<Sku>${item.sellerSku}</Sku>` : '';
      const skuXml = item.sku !== undefined ? `<ShopSku>${item.sku}</ShopSku>` : '';
      const statusXml = item.status !== undefined ? `<Status>${item.status}</Status>` : '';
      const quantityXml =
        item.quantityXml !== undefined ? item.quantityXml : '<Quantity>1</Quantity>';
      return `<OrderItem>
        <OrderItemId>${item.orderItemId}</OrderItemId>
        ${orderIdXml}
        ${sellerSkuXml}
        ${skuXml}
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

function isAction(url: string, action: string): boolean {
  return new URL(url).searchParams.get('Action') === action;
}

test('PendingUnitsRepositorySellerCenter paginates all pending orders until a short page', async () => {
  const getOrdersOffsets: string[] = [];
  const getOrdersLimits: string[] = [];
  const getOrdersStatuses: string[] = [];

  stubHttpGet(async (url) => {
    if (isAction(url, 'GetOrders')) {
      const params = new URL(url).searchParams;
      const offset = params.get('Offset') ?? '';
      getOrdersOffsets.push(offset);
      getOrdersLimits.push(params.get('Limit') ?? '');
      getOrdersStatuses.push(params.get('Status') ?? '');
      if (offset === '0') {
        return { status: 200, body: ordersXml(['1001', '1002']) };
      }
      return { status: 200, body: ordersXml(['1003']) };
    }
    if (isAction(url, 'GetMultipleOrderItems')) {
      return {
        status: 200,
        body: itemsXml([
          { orderItemId: '9001', orderId: '1001', sellerSku: '1901928641', status: 'pending', quantityXml: '<Quantity>2</Quantity>' },
          { orderItemId: '9002', orderId: '1002', sellerSku: '1901928641', status: 'pending', quantityXml: '<Quantity>3</Quantity>' },
          { orderItemId: '9003', orderId: '1003', sellerSku: '1901928641', status: 'pending', quantityXml: '<Quantity>4</Quantity>' }
        ])
      };
    }
    throw new Error(`Unexpected action for url ${url}`);
  });

  const repository = new PendingUnitsRepositorySellerCenter({ pageSize: 2, maxPages: 5 });
  const result = await repository.getPendingUnitsBySku('1901928641');

  assert.deepEqual(getOrdersOffsets, ['0', '2']);
  assert.deepEqual(getOrdersLimits, ['2', '2']);
  assert.deepEqual(getOrdersStatuses, ['pending', 'pending']);
  assert.equal(result.scannedOrders, 3);
  assert.equal(result.pendingUnits, 9);
  assert.deepEqual(result.items, [
    { orderId: '1001', orderItemId: '9001', quantity: 2 },
    { orderId: '1002', orderItemId: '9002', quantity: 3 },
    { orderId: '1003', orderItemId: '9003', quantity: 4 }
  ]);
});

test('PendingUnitsRepositorySellerCenter keeps only items whose Sku (seller SKU) equals the requested sku exactly', async () => {
  stubHttpGet(async (url) => {
    if (isAction(url, 'GetOrders')) {
      return { status: 200, body: ordersXml(['1001']) };
    }
    if (isAction(url, 'GetMultipleOrderItems')) {
      return {
        status: 200,
        body: itemsXml([
          { orderItemId: '9001', orderId: '1001', sellerSku: '1901928641', status: 'pending', quantityXml: '<Quantity>2</Quantity>' },
          { orderItemId: '9002', orderId: '1001', sellerSku: '19019286410', status: 'pending', quantityXml: '<Quantity>5</Quantity>' },
          { orderItemId: '9003', orderId: '1001', sellerSku: '190192864', status: 'pending', quantityXml: '<Quantity>7</Quantity>' },
          { orderItemId: '9004', orderId: '1001', sellerSku: '1901928642', status: 'pending', quantityXml: '<Quantity>9</Quantity>' }
        ])
      };
    }
    throw new Error(`Unexpected action for url ${url}`);
  });

  const repository = new PendingUnitsRepositorySellerCenter({ pageSize: 10 });
  const result = await repository.getPendingUnitsBySku('1901928641');

  assert.equal(result.pendingUnits, 2);
  assert.deepEqual(result.items, [
    { orderId: '1001', orderItemId: '9001', quantity: 2 }
  ]);
});

test('PendingUnitsRepositorySellerCenter counts only pending item statuses', async () => {
  stubHttpGet(async (url) => {
    if (isAction(url, 'GetOrders')) {
      return { status: 200, body: ordersXml(['1001']) };
    }
    if (isAction(url, 'GetMultipleOrderItems')) {
      return {
        status: 200,
        body: itemsXml([
          { orderItemId: '9001', orderId: '1001', sellerSku: '1901928641', status: 'pending', quantityXml: '<Quantity>2</Quantity>' },
          { orderItemId: '9002', orderId: '1001', sellerSku: '1901928641', status: 'ready_to_ship', quantityXml: '<Quantity>3</Quantity>' },
          { orderItemId: '9003', orderId: '1001', sellerSku: '1901928641', status: 'shipped', quantityXml: '<Quantity>4</Quantity>' },
          { orderItemId: '9004', orderId: '1001', sellerSku: '1901928641', quantityXml: '<Quantity>5</Quantity>' }
        ])
      };
    }
    throw new Error(`Unexpected action for url ${url}`);
  });

  const repository = new PendingUnitsRepositorySellerCenter({ pageSize: 10 });
  const result = await repository.getPendingUnitsBySku('1901928641');

  assert.equal(result.pendingUnits, 2);
  assert.deepEqual(result.items, [
    { orderId: '1001', orderItemId: '9001', quantity: 2 }
  ]);
});

test('PendingUnitsRepositorySellerCenter deduplicates matching items by OrderItemId', async () => {
  stubHttpGet(async (url) => {
    if (isAction(url, 'GetOrders')) {
      return { status: 200, body: ordersXml(['1001']) };
    }
    if (isAction(url, 'GetMultipleOrderItems')) {
      return {
        status: 200,
        body: itemsXml([
          { orderItemId: '9001', orderId: '1001', sellerSku: '1901928641', status: 'pending', quantityXml: '<Quantity>2</Quantity>' },
          { orderItemId: '9001', orderId: '1001', sellerSku: '1901928641', status: 'pending', quantityXml: '<Quantity>2</Quantity>' },
          { orderItemId: '9002', orderId: '1001', sellerSku: '1901928641', status: 'pending', quantityXml: '<Quantity>1</Quantity>' }
        ])
      };
    }
    throw new Error(`Unexpected action for url ${url}`);
  });

  const repository = new PendingUnitsRepositorySellerCenter({ pageSize: 10 });
  const result = await repository.getPendingUnitsBySku('1901928641');

  assert.equal(result.pendingUnits, 3);
  assert.deepEqual(result.items, [
    { orderId: '1001', orderItemId: '9001', quantity: 2 },
    { orderId: '1001', orderItemId: '9002', quantity: 1 }
  ]);
});

test('PendingUnitsRepositorySellerCenter counts an item without Quantity as one unit', async () => {
  stubHttpGet(async (url) => {
    if (isAction(url, 'GetOrders')) {
      return { status: 200, body: ordersXml(['1001', '1002']) };
    }
    if (isAction(url, 'GetMultipleOrderItems')) {
      return {
        status: 200,
        body: itemsXml([
          { orderItemId: '9001', orderId: '1001', sellerSku: '1901928641', status: 'pending', quantityXml: '' },
          { orderItemId: '9002', orderId: '1002', sellerSku: '1901928641', status: 'pending', quantityXml: '' }
        ])
      };
    }
    throw new Error(`Unexpected action for url ${url}`);
  });

  const repository = new PendingUnitsRepositorySellerCenter({ pageSize: 10 });
  const result = await repository.getPendingUnitsBySku('1901928641');

  assert.equal(result.pendingUnits, 2);
  assert.deepEqual(result.items, [
    { orderId: '1001', orderItemId: '9001', quantity: 1 },
    { orderId: '1002', orderItemId: '9002', quantity: 1 }
  ]);
});

const invalidItemQuantityCases: Array<{ name: string; quantityXml?: string }> = [
  { name: 'blank', quantityXml: '<Quantity>   </Quantity>' },
  { name: 'empty element', quantityXml: '<Quantity/>' },
  { name: 'non-numeric', quantityXml: '<Quantity>abc</Quantity>' },
  { name: 'non-finite', quantityXml: '<Quantity>Infinity</Quantity>' },
  { name: 'fractional', quantityXml: '<Quantity>2.5</Quantity>' },
  { name: 'negative', quantityXml: '<Quantity>-1</Quantity>' },
  { name: 'zero', quantityXml: '<Quantity>0</Quantity>' }
];

for (const invalidCase of invalidItemQuantityCases) {
  test(`PendingUnitsRepositorySellerCenter rejects a ${invalidCase.name} item quantity`, async () => {
    stubHttpGet(async (url) => {
      if (isAction(url, 'GetOrders')) {
        return { status: 200, body: ordersXml(['1001']) };
      }
      if (isAction(url, 'GetMultipleOrderItems')) {
        return {
          status: 200,
          body: itemsXml([
            {
              orderItemId: '9001',
              orderId: '1001',
              sellerSku: '1901928641',
              status: 'pending',
              quantityXml: invalidCase.quantityXml
            }
          ])
        };
      }
      throw new Error(`Unexpected action for url ${url}`);
    });

    const repository = new PendingUnitsRepositorySellerCenter({ pageSize: 10 });

    await assert.rejects(
      async () => repository.getPendingUnitsBySku('1901928641'),
      (err: unknown) => {
        assert.ok(err instanceof SellerCenterPendingUnitsError);
        assert.equal(err.code, 'invalid_quantity');
        return true;
      }
    );
  });
}

test('PendingUnitsRepositorySellerCenter returns an error instead of zero when GetOrders fails upstream', async () => {
  stubHttpGet(async (url) => {
    if (isAction(url, 'GetOrders')) {
      return { status: 500, body: '<html>upstream failure</html>' };
    }
    throw new Error(`Unexpected action for url ${url}`);
  });

  const repository = new PendingUnitsRepositorySellerCenter({ pageSize: 10 });

  await assert.rejects(
    async () => repository.getPendingUnitsBySku('1901928641'),
    (err: unknown) => {
      assert.ok(err instanceof SellerCenterPendingUnitsError);
      assert.equal(err.code, 'upstream_error');
      return true;
    }
  );
});

test('PendingUnitsRepositorySellerCenter propagates a Seller Center timeout instead of returning a partial result', async () => {
  stubHttpGet(async (url) => {
    if (isAction(url, 'GetOrders')) {
      return { status: 200, body: ordersXml(['1001']) };
    }
    const timeoutError = new Error('Seller Center request timed out after 20ms');
    timeoutError.name = 'SellerCenterRequestTimeoutError';
    throw timeoutError;
  });

  const repository = new PendingUnitsRepositorySellerCenter({ pageSize: 10 });

  await assert.rejects(
    async () => repository.getPendingUnitsBySku('1901928641'),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.equal(err.name, 'SellerCenterRequestTimeoutError');
      return true;
    }
  );
});

test('PendingUnitsRepositorySellerCenter fails when pagination exceeds the page cap', async () => {
  stubHttpGet(async (url) => {
    if (isAction(url, 'GetOrders')) {
      const offset = new URL(url).searchParams.get('Offset') ?? '0';
      const orderId = String(1000 + Number(offset));
      return { status: 200, body: ordersXml([orderId]) };
    }
    throw new Error(`Unexpected action for url ${url}`);
  });

  const repository = new PendingUnitsRepositorySellerCenter({ pageSize: 1, maxPages: 2 });

  await assert.rejects(
    async () => repository.getPendingUnitsBySku('1901928641'),
    (err: unknown) => {
      assert.ok(err instanceof SellerCenterPendingUnitsError);
      assert.equal(err.code, 'incomplete_pagination');
      return true;
    }
  );
});

test('PendingUnitsRepositorySellerCenter fails on duplicate orders across pages', async () => {
  stubHttpGet(async (url) => {
    if (isAction(url, 'GetOrders')) {
      const offset = new URL(url).searchParams.get('Offset') ?? '0';
      return { status: 200, body: ordersXml(offset === '0' ? ['1001', '1002'] : ['1001']) };
    }
    throw new Error(`Unexpected action for url ${url}`);
  });

  const repository = new PendingUnitsRepositorySellerCenter({ pageSize: 2, maxPages: 5 });

  await assert.rejects(
    async () => repository.getPendingUnitsBySku('1901928641'),
    (err: unknown) => {
      assert.ok(err instanceof SellerCenterPendingUnitsError);
      assert.equal(err.code, 'inconsistent_pagination');
      return true;
    }
  );
});

test('PendingUnitsRepositorySellerCenter prefers GetMultipleOrderItems and falls back to GetOrderItems per order', async () => {
  const actions: string[] = [];

  stubHttpGet(async (url) => {
    const action = new URL(url).searchParams.get('Action') ?? '';
    actions.push(action);

    if (action === 'GetOrders') {
      return { status: 200, body: ordersXml(['1001', '1002']) };
    }
    if (action === 'GetMultipleOrderItems') {
      return { status: 500, body: '<html>unsupported</html>' };
    }
    if (action === 'GetOrderItems') {
      const orderId = new URL(url).searchParams.get('OrderId') ?? '';
      return {
        status: 200,
        body: itemsXml([
          {
            orderItemId: orderId === '1001' ? '9001' : '9002',
            sellerSku: '1901928641',
            status: 'pending',
            quantityXml: '<Quantity>1</Quantity>'
          }
        ])
      };
    }
    throw new Error(`Unexpected action ${action}`);
  });

  const repository = new PendingUnitsRepositorySellerCenter({ pageSize: 10, itemBatchSize: 10 });
  const result = await repository.getPendingUnitsBySku('1901928641');

  assert.equal(result.pendingUnits, 2);
  assert.deepEqual(result.items, [
    { orderId: '1001', orderItemId: '9001', quantity: 1 },
    { orderId: '1002', orderItemId: '9002', quantity: 1 }
  ]);
  assert.deepEqual(actions, [
    'GetOrders',
    'GetMultipleOrderItems',
    'GetOrderItems',
    'GetOrderItems'
  ]);
});

test('PendingUnitsRepositorySellerCenter rejects a GetOrders response without SuccessResponse.Body', async () => {
  stubHttpGet(async (url) => {
    if (isAction(url, 'GetOrders')) {
      return { status: 200, body: '{"SuccessResponse":{}}' };
    }
    throw new Error(`Unexpected action for url ${url}`);
  });

  const repository = new PendingUnitsRepositorySellerCenter({ pageSize: 10 });

  await assert.rejects(
    async () => repository.getPendingUnitsBySku('1901928641'),
    (err: unknown) => {
      assert.ok(err instanceof SellerCenterPendingUnitsError);
      assert.equal(err.code, 'upstream_error');
      assert.equal(err.stage, 'GetOrders');
      return true;
    }
  );
});

test('PendingUnitsRepositorySellerCenter rejects a GetOrders response without an Orders container', async () => {
  stubHttpGet(async (url) => {
    if (isAction(url, 'GetOrders')) {
      return {
        status: 200,
        body: `<?xml version="1.0" encoding="UTF-8"?>
<SuccessResponse>
  <Body></Body>
</SuccessResponse>`
      };
    }
    throw new Error(`Unexpected action for url ${url}`);
  });

  const repository = new PendingUnitsRepositorySellerCenter({ pageSize: 10 });

  await assert.rejects(
    async () => repository.getPendingUnitsBySku('1901928641'),
    (err: unknown) => {
      assert.ok(err instanceof SellerCenterPendingUnitsError);
      assert.equal(err.code, 'upstream_error');
      assert.equal(err.stage, 'GetOrders');
      return true;
    }
  );
});

test('PendingUnitsRepositorySellerCenter falls back per order when a batch omits a requested order and fails if fallback fails', async () => {
  stubHttpGet(async (url) => {
    if (isAction(url, 'GetOrders')) {
      return { status: 200, body: ordersXml(['1001', '1002']) };
    }
    if (isAction(url, 'GetMultipleOrderItems')) {
      return {
        status: 200,
        body: itemsXml([
          {
            orderItemId: '9001',
            orderId: '1001',
            sellerSku: '1901928641',
            status: 'pending',
            quantityXml: '<Quantity>1</Quantity>'
          }
        ])
      };
    }
    if (isAction(url, 'GetOrderItems')) {
      return { status: 503, body: '<html>unavailable</html>' };
    }
    throw new Error(`Unexpected action for url ${url}`);
  });

  const repository = new PendingUnitsRepositorySellerCenter({ pageSize: 10, itemBatchSize: 10 });

  await assert.rejects(
    async () => repository.getPendingUnitsBySku('1901928641'),
    (err: unknown) => {
      assert.ok(err instanceof SellerCenterPendingUnitsError);
      assert.equal(err.code, 'upstream_error');
      return true;
    }
  );
});

test('PendingUnitsRepositorySellerCenter fetches with GetOrderItems the orders omitted by a batch response', async () => {
  const fallbackOrderIds: string[] = [];

  stubHttpGet(async (url) => {
    if (isAction(url, 'GetOrders')) {
      return { status: 200, body: ordersXml(['1001', '1002']) };
    }
    if (isAction(url, 'GetMultipleOrderItems')) {
      return {
        status: 200,
        body: itemsXml([
          {
            orderItemId: '9001',
            orderId: '1001',
            sellerSku: '1901928641',
            status: 'pending',
            quantityXml: '<Quantity>1</Quantity>'
          }
        ])
      };
    }
    if (isAction(url, 'GetOrderItems')) {
      const orderId = new URL(url).searchParams.get('OrderId') ?? '';
      fallbackOrderIds.push(orderId);
      return {
        status: 200,
        body: itemsXml([
          {
            orderItemId: '9002',
            sellerSku: '1901928641',
            status: 'pending',
            quantityXml: '<Quantity>2</Quantity>'
          }
        ])
      };
    }
    throw new Error(`Unexpected action for url ${url}`);
  });

  const repository = new PendingUnitsRepositorySellerCenter({ pageSize: 10, itemBatchSize: 10 });
  const result = await repository.getPendingUnitsBySku('1901928641');

  assert.deepEqual(fallbackOrderIds, ['1002']);
  assert.equal(result.pendingUnits, 3);
  assert.deepEqual(result.items, [
    { orderId: '1001', orderItemId: '9001', quantity: 1 },
    { orderId: '1002', orderItemId: '9002', quantity: 2 }
  ]);
});

test('PendingUnitsRepositorySellerCenter rejects a batch response missing the OrderItems container', async () => {
  stubHttpGet(async (url) => {
    if (isAction(url, 'GetOrders')) {
      return { status: 200, body: ordersXml(['1001']) };
    }
    if (isAction(url, 'GetMultipleOrderItems')) {
      return { status: 200, body: '{"SuccessResponse":{"Body":{}}}' };
    }
    if (isAction(url, 'GetOrderItems')) {
      return {
        status: 200,
        body: itemsXml([
          {
            orderItemId: '9001',
            sellerSku: '1901928641',
            status: 'pending',
            quantityXml: '<Quantity>1</Quantity>'
          }
        ])
      };
    }
    throw new Error(`Unexpected action for url ${url}`);
  });

  const repository = new PendingUnitsRepositorySellerCenter({ pageSize: 10, itemBatchSize: 10 });

  await assert.rejects(
    async () => repository.getPendingUnitsBySku('1901928641'),
    (err: unknown) => {
      assert.ok(err instanceof SellerCenterPendingUnitsError);
      assert.equal(err.code, 'upstream_error');
      assert.equal(err.stage, 'GetMultipleOrderItems');
      return true;
    }
  );
});

test('PendingUnitsRepositorySellerCenter rejects a present null item Quantity', async () => {
  stubHttpGet(async (url) => {
    if (isAction(url, 'GetOrders')) {
      return { status: 200, body: ordersXml(['1001']) };
    }
    if (isAction(url, 'GetMultipleOrderItems')) {
      return {
        status: 200,
        body: JSON.stringify({
          SuccessResponse: {
            Body: {
              OrderItems: {
                OrderItem: [
                  {
                    OrderItemId: '9001',
                    OrderId: '1001',
                    Sku: '1901928641',
                    Status: 'pending',
                    Quantity: null
                  }
                ]
              }
            }
          }
        })
      };
    }
    throw new Error(`Unexpected action for url ${url}`);
  });

  const repository = new PendingUnitsRepositorySellerCenter({ pageSize: 10 });

  await assert.rejects(
    async () => repository.getPendingUnitsBySku('1901928641'),
    (err: unknown) => {
      assert.ok(err instanceof SellerCenterPendingUnitsError);
      assert.equal(err.code, 'invalid_quantity');
      return true;
    }
  );
});

test('PendingUnitsRepositorySellerCenter fails closed when an item has no Sku even if ShopSku matches', async () => {
  stubHttpGet(async (url) => {
    if (isAction(url, 'GetOrders')) {
      return { status: 200, body: ordersXml(['1001']) };
    }
    if (isAction(url, 'GetMultipleOrderItems')) {
      return {
        status: 200,
        body: itemsXml([
          {
            orderItemId: '9001',
            orderId: '1001',
            sku: '1901928641',
            status: 'pending',
            quantityXml: '<Quantity>1</Quantity>'
          }
        ])
      };
    }
    throw new Error(`Unexpected action for url ${url}`);
  });

  const repository = new PendingUnitsRepositorySellerCenter({ pageSize: 10 });

  await assert.rejects(
    async () => repository.getPendingUnitsBySku('1901928641'),
    (err: unknown) => {
      assert.ok(err instanceof SellerCenterPendingUnitsError);
      assert.equal(err.code, 'invalid_item');
      return true;
    }
  );
});

test('PendingUnitsRepositorySellerCenter answers zero for a complete scan with no pending orders', async () => {
  stubHttpGet(async (url) => {
    if (isAction(url, 'GetOrders')) {
      return { status: 200, body: emptyOrdersXml() };
    }
    throw new Error(`Unexpected action for url ${url}`);
  });

  const repository = new PendingUnitsRepositorySellerCenter({ pageSize: 10 });
  const result = await repository.getPendingUnitsBySku('1901928641');

  assert.deepEqual(result, {
    sellerSku: '1901928641',
    pendingUnits: 0,
    items: [],
    scannedOrders: 0
  });
});

test('PendingUnitsRepositorySellerCenter maps an ErrorResponse from GetOrders to an upstream error', async () => {
  stubHttpGet(async (url) => {
    if (isAction(url, 'GetOrders')) {
      return { status: 200, body: errorXml('GetOrders', '1001', 'Invalid status') };
    }
    throw new Error(`Unexpected action for url ${url}`);
  });

  const repository = new PendingUnitsRepositorySellerCenter({ pageSize: 10 });

  await assert.rejects(
    async () => repository.getPendingUnitsBySku('1901928641'),
    (err: unknown) => {
      assert.ok(err instanceof SellerCenterPendingUnitsError);
      assert.equal(err.code, 'upstream_error');
      return true;
    }
  );
});

test('PendingUnitsRepositorySellerCenter fails closed when the per-order fallback returns no items for an omitted order', async () => {
  stubHttpGet(async (url) => {
    if (isAction(url, 'GetOrders')) {
      return { status: 200, body: ordersXml(['1001', '1002']) };
    }
    if (isAction(url, 'GetMultipleOrderItems')) {
      return {
        status: 200,
        body: itemsXml([{ orderItemId: '9001', orderId: '1001', sellerSku: '1901928641', status: 'pending' }])
      };
    }
    if (isAction(url, 'GetOrderItems')) {
      return {
        status: 200,
        body: JSON.stringify({ SuccessResponse: { Body: { OrderItems: { OrderItem: [] } } } })
      };
    }
    throw new Error(`Unexpected action for url ${url}`);
  });

  const repository = new PendingUnitsRepositorySellerCenter({ pageSize: 10 });

  await assert.rejects(async () => repository.getPendingUnitsBySku('1901928641'));
});
