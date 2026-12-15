import test from 'node:test';
import assert from 'node:assert/strict';
import { createStockV1Router } from '../interfaces/http/routes/stockV1Routes';
import * as sellerCenterClient from '../infrastructure/sellercenter/sellerCenterClient';

const originalHttpGet = sellerCenterClient.httpGet;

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

function getStockRouteHandler() {
  const router = createStockV1Router();
  const stack = (router as any).stack as Array<any>;
  const layer = stack.find((entry) => entry.route?.path === '/:sku');

  if (!layer) {
    throw new Error('Stock route not found in router stack');
  }

  return layer.route.stack[0].handle as (req: any, res: any) => Promise<unknown>;
}

function stubGetStock(status: number, body: string): void {
  (sellerCenterClient as unknown as { httpGet: typeof sellerCenterClient.httpGet }).httpGet =
    async () => ({ status, body });
}

async function callGetStock(sku: string) {
  const handler = getStockRouteHandler();
  const req = {
    params: { sku },
    method: 'GET',
    originalUrl: `/v1/stock/${sku}`,
    headers: {}
  };
  const res = createMockResponse();

  await handler(req, res as any);

  return res;
}

test.afterEach(() => {
  (sellerCenterClient as unknown as { httpGet: typeof sellerCenterClient.httpGet }).httpGet =
    originalHttpGet;
});

test('GET /v1/stock/:sku keeps valid stock responses unchanged', async () => {
  stubGetStock(
    200,
    `<?xml version="1.0" encoding="UTF-8"?>
<SuccessResponse>
  <Body>
    <Stocks>
      <SellerWarehouses>
        <Warehouse>
          <SellerWarehouseId>W-1</SellerWarehouseId>
          <FacilityID>GSC-SCBFD321E8A8D71</FacilityID>
          <SellerSku>1901928641</SellerSku>
          <Quantity>2</Quantity>
        </Warehouse>
      </SellerWarehouses>
    </Stocks>
  </Body>
</SuccessResponse>`
  );

  const res = await callGetStock('1901928641');

  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, {
    sku: '1901928641',
    totalQuantity: 2,
    warehouses: [
      {
        sellerWarehouseId: 'W-1',
        facilityId: 'GSC-SCBFD321E8A8D71',
        sellerSku: '1901928641',
        quantity: 2
      }
    ]
  });
});

test('GET /v1/stock/:sku keeps the empty GetStock not-found 404 behavior', async () => {
  stubGetStock(
    200,
    `<?xml version="1.0" encoding="UTF-8"?>
<SuccessResponse>
  <Body></Body>
</SuccessResponse>`
  );

  const res = await callGetStock('1901928641');

  assert.equal(res.statusCode, 404);
  assert.deepEqual(res.body, {
    error: 'SKU no encontrado en Falabella Seller Center',
    details: {
      code: 'stock_not_found',
      message: 'Stock not found for requested SellerSku'
    }
  });
});

test('GET /v1/stock/:sku rejects an invalid stock quantity with 502 and no number', async () => {
  stubGetStock(
    200,
    `<?xml version="1.0" encoding="UTF-8"?>
<SuccessResponse>
  <Body>
    <Stocks>
      <SellerWarehouses>
        <Warehouse>
          <FacilityID>GSC-SCBFD321E8A8D71</FacilityID>
          <SellerSku>1901928641</SellerSku>
          <Quantity>abc</Quantity>
        </Warehouse>
      </SellerWarehouses>
    </Stocks>
  </Body>
</SuccessResponse>`
  );

  const res = await callGetStock('1901928641');

  assert.equal(res.statusCode, 502);
  assert.deepEqual(res.body, {
    error: 'Error consultando Falabella Seller Center GetStock'
  });
});

test('GET /v1/stock/:sku maps a Seller Center timeout to a non-2xx typed error', async () => {
  (sellerCenterClient as unknown as { httpGet: typeof sellerCenterClient.httpGet }).httpGet =
    async () => {
      const err = new Error('Seller Center request timed out after 20ms');
      err.name = 'SellerCenterRequestTimeoutError';
      throw err;
    };

  const res = await callGetStock('1901928641');

  assert.equal(res.statusCode, 504);
  assert.deepEqual(res.body, {
    error: 'Error consultando Falabella Seller Center GetStock'
  });
});
