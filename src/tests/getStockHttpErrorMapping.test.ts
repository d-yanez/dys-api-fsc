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

function errorResponseXml(errorCode: string, errorMessage: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<ErrorResponse>
  <Head>
    <RequestAction>GetStock</RequestAction>
    <ErrorType>Sender</ErrorType>
    <ErrorCode>${errorCode}</ErrorCode>
    <ErrorMessage>${errorMessage}</ErrorMessage>
  </Head>
  <Body/>
</ErrorResponse>`;
}

const unknownSkuErrorBody = errorResponseXml('1001', 'Invalid Seller Sku List: 4704751088');

const notFoundBody = {
  error: 'SKU no encontrado en Falabella Seller Center',
  details: {
    code: '1001',
    message: 'Invalid Seller Sku List: 4704751088'
  }
};

const upstreamErrorBody = {
  error: 'Error consultando Falabella Seller Center GetStock'
};

test.afterEach(() => {
  (sellerCenterClient as unknown as { httpGet: typeof sellerCenterClient.httpGet }).httpGet =
    originalHttpGet;
});

test('GET /v1/stock/:sku maps the production HTTP 400 unknown-SKU ErrorResponse to 404', async () => {
  stubGetStock(400, unknownSkuErrorBody);

  const res = await callGetStock('4704751088');

  assert.equal(res.statusCode, 404);
  assert.deepEqual(res.body, notFoundBody);
});

test('GET /v1/stock/:sku keeps mapping the same ErrorResponse sent with HTTP 200 to 404', async () => {
  stubGetStock(200, unknownSkuErrorBody);

  const res = await callGetStock('4704751088');

  assert.equal(res.statusCode, 404);
  assert.deepEqual(res.body, notFoundBody);
});

test('GET /v1/stock/:sku never turns another HTTP 400 ErrorCode into a local SKU validation error', async () => {
  stubGetStock(400, errorResponseXml('1002', 'Invalid sku'));

  const res = await callGetStock('4704751088');

  assert.equal(res.statusCode, 502);
  assert.deepEqual(res.body, upstreamErrorBody);
});

test('GET /v1/stock/:sku answers 502 for an HTTP 400 ErrorResponse with another ErrorCode', async () => {
  stubGetStock(400, errorResponseXml('1002', 'Unexpected sender failure'));

  const res = await callGetStock('4704751088');

  assert.equal(res.statusCode, 502);
  assert.deepEqual(res.body, upstreamErrorBody);
});

test('GET /v1/stock/:sku answers 502 for an HTTP 400 with an unparseable body', async () => {
  stubGetStock(400, '<html><body><h1>400 Bad Request</h1></body></html>');

  const res = await callGetStock('4704751088');

  assert.equal(res.statusCode, 502);
  assert.deepEqual(res.body, upstreamErrorBody);
});

test('GET /v1/stock/:sku keeps 502 for an HTTP 500 carrying the same ErrorResponse body', async () => {
  stubGetStock(500, unknownSkuErrorBody);

  const res = await callGetStock('4704751088');

  assert.equal(res.statusCode, 502);
  assert.deepEqual(res.body, upstreamErrorBody);
});
