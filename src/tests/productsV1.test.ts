import test from 'node:test';
import assert from 'node:assert/strict';
import { createProductsV1Router } from '../interfaces/http/routes/productsV1Routes';
import { ListProductsUseCase } from '../application/use-cases/listProductsUseCase';
import {
  ProductRepositorySellerCenter,
  SellerCenterProductsError
} from '../infrastructure/sellercenter/productRepositorySellerCenter';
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

function getProductsHandler(executor: {
  execute: (offset: number, limit: number) => Promise<unknown>;
}) {
  const router = createProductsV1Router(executor as any);
  const stack = (router as any).stack as Array<any>;
  const layer = stack.find((entry) => entry.route?.path === '/');
  if (!layer) {
    throw new Error('Products route not found in router stack');
  }
  return layer.route.stack[0].handle as (req: any, res: any) => Promise<unknown>;
}

async function callProducts(
  query: Record<string, unknown>,
  executor: { execute: (offset: number, limit: number) => Promise<unknown> }
) {
  const handler = getProductsHandler(executor);
  const req = {
    query,
    params: {},
    method: 'GET',
    originalUrl: '/v1/products',
    headers: {}
  };
  const res = createMockResponse();
  await handler(req, res as any);
  return res;
}

test('GET /v1/products uses offset 0 and limit 500 defaults and returns the exact contract', async () => {
  const calls: Array<[number, number]> = [];
  const res = await callProducts(
    {},
    {
      async execute(offset, limit) {
        calls.push([offset, limit]);
        return {
          success: true,
          offset,
          limit,
          products: [{ sellerSku: '4098192746', shopSku: '155109315', status: 'active' }]
        };
      }
    }
  );

  assert.deepEqual(calls, [[0, 500]]);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, {
    success: true,
    offset: 0,
    limit: 500,
    products: [{ sellerSku: '4098192746', shopSku: '155109315', status: 'active' }]
  });
});

test('GET /v1/products forwards explicit offset and limit', async () => {
  const calls: Array<[number, number]> = [];
  const res = await callProducts(
    { offset: '10', limit: '25' },
    {
      async execute(offset, limit) {
        calls.push([offset, limit]);
        return { success: true, offset, limit, products: [] };
      }
    }
  );

  assert.deepEqual(calls, [[10, 25]]);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { success: true, offset: 10, limit: 25, products: [] });
});

const invalidProductQueries: Array<{ name: string; query: Record<string, unknown> }> = [
  { name: 'negative offset', query: { offset: '-1' } },
  { name: 'non-numeric offset', query: { offset: 'abc' } },
  { name: 'fractional offset', query: { offset: '1.5' } },
  { name: 'empty offset', query: { offset: '' } },
  { name: 'limit zero', query: { limit: '0' } },
  { name: 'limit above 500', query: { limit: '501' } },
  { name: 'negative limit', query: { limit: '-5' } },
  { name: 'non-numeric limit', query: { limit: 'abc' } },
  { name: 'fractional limit', query: { limit: '1.5' } },
  { name: 'empty limit', query: { limit: '' } },
  { name: 'repeated offset', query: { offset: ['0', '1'] } },
  { name: 'repeated limit', query: { limit: ['10', '20'] } }
];

for (const invalidCase of invalidProductQueries) {
  test(`GET /v1/products returns 400 for ${invalidCase.name}`, async () => {
    let called = false;
    const res = await callProducts(invalidCase.query, {
      async execute() {
        called = true;
        return { success: true, offset: 0, limit: 500, products: [] };
      }
    });

    assert.equal(called, false);
    assert.equal(res.statusCode, 400);
    assert.equal((res.body as any).success, false);
    assert.equal(typeof (res.body as any).error, 'string');
  });
}

test('GET /v1/products maps a malformed upstream response to 502 without a partial page', async () => {
  const res = await callProducts(
    {},
    {
      async execute() {
        throw new SellerCenterProductsError(
          'Product is missing SellerSku',
          'malformed_response'
        );
      }
    }
  );

  assert.equal(res.statusCode, 502);
  assert.deepEqual(res.body, {
    success: false,
    error: 'malformed_response',
    message: 'Product is missing SellerSku'
  });
});

test('GET /v1/products maps an upstream failure to 502', async () => {
  const res = await callProducts(
    {},
    {
      async execute() {
        throw new SellerCenterProductsError(
          'Seller Center GetProducts HTTP 500',
          'upstream_error'
        );
      }
    }
  );

  assert.equal(res.statusCode, 502);
  assert.deepEqual(res.body, {
    success: false,
    error: 'upstream_error',
    message: 'Seller Center GetProducts HTTP 500'
  });
});

test('GET /v1/products maps a Seller Center timeout to 504', async () => {
  const res = await callProducts(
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

test('GET /v1/products maps unexpected errors to 500', async () => {
  const res = await callProducts(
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
    message: 'Error interno consultando productos'
  });
});

test('ListProductsUseCase validates offset and limit ranges', async () => {
  const repo = {
    async listProducts() {
      return { products: [] };
    }
  };
  const useCase = new ListProductsUseCase(repo);

  await assert.rejects(async () => useCase.execute(-1, 500), { message: 'Invalid offset' });
  await assert.rejects(async () => useCase.execute(1.5, 500), { message: 'Invalid offset' });
  await assert.rejects(async () => useCase.execute(0, 0), { message: 'Invalid limit' });
  await assert.rejects(async () => useCase.execute(0, 501), { message: 'Invalid limit' });
  await assert.rejects(async () => useCase.execute(0, 2.5), { message: 'Invalid limit' });

  const result = await useCase.execute(0, 500);
  assert.deepEqual(result, { success: true, offset: 0, limit: 500, products: [] });
});

test('ProductRepositorySellerCenter.listProducts calls GetProducts with Offset/Limit and maps the page', async () => {
  const seenUrls: string[] = [];
  (sellerCenterClient as unknown as { httpGet: typeof sellerCenterClient.httpGet }).httpGet =
    async (url: string) => {
      seenUrls.push(url);
      return {
        status: 200,
        body: JSON.stringify({
          SuccessResponse: {
            Body: {
              Products: {
                Product: [
                  { SellerSku: '4098192746', ShopSku: '155109315', Status: 'active' },
                  { SellerSku: 1543210283, ShopSku: 155109316, Status: 'inactive' }
                ]
              }
            }
          }
        })
      };
    };

  const repository = new ProductRepositorySellerCenter();
  const page = await repository.listProducts(10, 25);

  assert.equal(seenUrls.length, 1);
  const params = new URL(seenUrls[0]).searchParams;
  assert.equal(params.get('Action'), 'GetProducts');
  assert.equal(params.get('Version'), '1.0');
  assert.equal(params.get('Offset'), '10');
  assert.equal(params.get('Limit'), '25');
  assert.equal(params.has('SkuSellerList'), false);

  assert.deepEqual(page, {
    products: [
      { sellerSku: '4098192746', shopSku: '155109315', status: 'active' },
      { sellerSku: '1543210283', shopSku: '155109316', status: 'inactive' }
    ]
  });
});

test('ProductRepositorySellerCenter.listProducts parses XML pages', async () => {
  (sellerCenterClient as unknown as { httpGet: typeof sellerCenterClient.httpGet }).httpGet =
    async () => ({
      status: 200,
      body: `<SuccessResponse>
        <Body>
          <Products>
            <Product>
              <SellerSku>4098192746</SellerSku>
              <ShopSku>155109315</ShopSku>
              <Status>active</Status>
            </Product>
          </Products>
        </Body>
      </SuccessResponse>`
    });

  const repository = new ProductRepositorySellerCenter();
  const page = await repository.listProducts(0, 500);

  assert.deepEqual(page, {
    products: [{ sellerSku: '4098192746', shopSku: '155109315', status: 'active' }]
  });
});

test('ProductRepositorySellerCenter.listProducts parses a real-size page whose descriptions carry more than 1000 escaped entities', async () => {
  const description = '&lt;p&gt;Caf&amp;eacute; &amp; t&amp;eacute;&lt;/p&gt;'.repeat(400);
  const product = (sku: string, shop: string) => `<Product>
    <SellerSku>${sku}</SellerSku>
    <ShopSku>${shop}</ShopSku>
    <Name>Set &amp; caja</Name>
    <Description>${description}</Description>
    <Status>active</Status>
  </Product>`;
  (sellerCenterClient as unknown as { httpGet: typeof sellerCenterClient.httpGet }).httpGet =
    async () => ({
      status: 200,
      body: `<?xml version="1.0" encoding="UTF-8"?><SuccessResponse><Body><Products>${product('4098192746', '155109315')}${product('A&amp;B-1', '1')}</Products></Body></SuccessResponse>`
    });

  const repository = new ProductRepositorySellerCenter();
  const page = await repository.listProducts(0, 500);

  assert.deepEqual(page, {
    products: [
      { sellerSku: '4098192746', shopSku: '155109315', status: 'active', name: 'Set & caja' },
      { sellerSku: 'A&B-1', shopSku: '1', status: 'active', name: 'Set & caja' }
    ]
  });
});

test('ProductRepositorySellerCenter.listProducts accepts an explicit empty Products page', async () => {
  (sellerCenterClient as unknown as { httpGet: typeof sellerCenterClient.httpGet }).httpGet =
    async () => ({
      status: 200,
      body: `<?xml version="1.0" encoding="UTF-8"?>
<SuccessResponse>
  <Body>
    <Products></Products>
  </Body>
</SuccessResponse>`
    });

  const repository = new ProductRepositorySellerCenter();
  const page = await repository.listProducts(500, 500);

  assert.deepEqual(page, { products: [] });
});

test('ProductRepositorySellerCenter.listProducts rejects a response without SuccessResponse.Body', async () => {
  (sellerCenterClient as unknown as { httpGet: typeof sellerCenterClient.httpGet }).httpGet =
    async () => ({ status: 200, body: JSON.stringify({ SuccessResponse: {} }) });

  const repository = new ProductRepositorySellerCenter();
  await assert.rejects(
    async () => repository.listProducts(0, 500),
    (err: unknown) => {
      assert.ok(err instanceof SellerCenterProductsError);
      assert.equal(err.code, 'malformed_response');
      return true;
    }
  );
});

test('ProductRepositorySellerCenter.listProducts rejects a response without a Products container', async () => {
  (sellerCenterClient as unknown as { httpGet: typeof sellerCenterClient.httpGet }).httpGet =
    async () => ({
      status: 200,
      body: `<?xml version="1.0" encoding="UTF-8"?>
<SuccessResponse>
  <Body></Body>
</SuccessResponse>`
    });

  const repository = new ProductRepositorySellerCenter();
  await assert.rejects(
    async () => repository.listProducts(0, 500),
    (err: unknown) => {
      assert.ok(err instanceof SellerCenterProductsError);
      assert.equal(err.code, 'malformed_response');
      return true;
    }
  );
});

test('ProductRepositorySellerCenter.listProducts rejects a page when any product lacks SellerSku', async () => {
  (sellerCenterClient as unknown as { httpGet: typeof sellerCenterClient.httpGet }).httpGet =
    async () => ({
      status: 200,
      body: JSON.stringify({
        SuccessResponse: {
          Body: {
            Products: {
              Product: [
                { SellerSku: '4098192746', ShopSku: '155109315', Status: 'active' },
                { ShopSku: '155109316', Status: 'active' }
              ]
            }
          }
        }
      })
    });

  const repository = new ProductRepositorySellerCenter();
  await assert.rejects(
    async () => repository.listProducts(0, 500),
    (err: unknown) => {
      assert.ok(err instanceof SellerCenterProductsError);
      assert.equal(err.code, 'malformed_response');
      return true;
    }
  );
});

test('ProductRepositorySellerCenter.listProducts rejects a non-200 response as upstream error', async () => {
  (sellerCenterClient as unknown as { httpGet: typeof sellerCenterClient.httpGet }).httpGet =
    async () => ({ status: 500, body: '<html>failure</html>' });

  const repository = new ProductRepositorySellerCenter();
  await assert.rejects(
    async () => repository.listProducts(0, 500),
    (err: unknown) => {
      assert.ok(err instanceof SellerCenterProductsError);
      assert.equal(err.code, 'upstream_error');
      return true;
    }
  );
});
