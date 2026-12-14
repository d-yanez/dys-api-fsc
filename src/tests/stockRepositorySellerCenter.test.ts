import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  StockRepositorySellerCenter,
  SellerCenterGetStockError,
  SellerCenterStockNotFoundError,
  SellerCenterUpdateStockError,
  SellerCenterFeedStatusError
} from '../infrastructure/sellercenter/stockRepositorySellerCenter';
import * as sellerCenterClient from '../infrastructure/sellercenter/sellerCenterClient';
import { env } from '../infrastructure/config/env';

const originalHttpGet = sellerCenterClient.httpGet;
const originalHttpPost = sellerCenterClient.httpPost;
const originalFacilityId = process.env.SC_GSC_FACILITY_ID;

test.afterEach(() => {
  (sellerCenterClient as unknown as { httpGet: typeof sellerCenterClient.httpGet }).httpGet =
    originalHttpGet;
  (sellerCenterClient as unknown as { httpPost: typeof sellerCenterClient.httpPost }).httpPost =
    originalHttpPost;
  process.env.SC_GSC_FACILITY_ID = originalFacilityId;
});

test('StockRepositorySellerCenter signs and sends GetStock with an unbracketed SellerSku', async () => {
  let requestedUrl = '';

  (sellerCenterClient as unknown as { httpGet: typeof sellerCenterClient.httpGet }).httpGet =
    async (url) => {
      requestedUrl = url;
      return {
        status: 200,
        body: `<?xml version="1.0" encoding="UTF-8"?>
<SuccessResponse>
  <Body>
    <Stocks>
      <SellerWarehouses>
        <Warehouse>
          <FacilityID>FAC-1</FacilityID>
          <SellerSku>4441904428</SellerSku>
          <Quantity>2</Quantity>
        </Warehouse>
      </SellerWarehouses>
    </Stocks>
  </Body>
</SuccessResponse>`
      };
    };

  const repository = new StockRepositorySellerCenter();
  await repository.getStockBySku('4441904428');

  const url = new URL(requestedUrl);
  assert.equal(url.searchParams.get('SellerSku'), '4441904428');
  assert.equal(url.searchParams.has('SellerSku[0]'), false);
  assert.equal(url.searchParams.has('SellerSku[]'), false);

  const actualSignature = url.searchParams.get('Signature');
  assert.ok(actualSignature);

  const signedQuery = [...url.searchParams.entries()]
    .filter(([key]) => key !== 'Signature')
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
    .join('&');
  const expectedSignature = crypto
    .createHmac('sha256', env.scApiKey)
    .update(signedQuery)
    .digest('hex');

  assert.equal(actualSignature, expectedSignature);
});

test('StockRepositorySellerCenter maps SuccessResponse XML to JSON contract', async () => {
  (sellerCenterClient as unknown as { httpGet: typeof sellerCenterClient.httpGet }).httpGet =
    async () => ({
      status: 200,
      body: `<?xml version="1.0" encoding="UTF-8"?>
<SuccessResponse>
  <Body>
    <Stocks>
      <SellerWarehouses>
        <Warehouse>
          <SellerWarehouseId></SellerWarehouseId>
          <FacilityID>FAC-1</FacilityID>
          <SellerSku>1901928641</SellerSku>
          <Quantity>2</Quantity>
        </Warehouse>
        <Warehouse>
          <SellerWarehouseId>W-2</SellerWarehouseId>
          <FacilityID>FAC-2</FacilityID>
          <SellerSku>1901928641</SellerSku>
          <Quantity>3</Quantity>
        </Warehouse>
      </SellerWarehouses>
    </Stocks>
  </Body>
</SuccessResponse>`
    });

  const repository = new StockRepositorySellerCenter();
  const result = await repository.getStockBySku('1901928641');

  assert.equal(result.sku, '1901928641');
  assert.equal(result.totalQuantity, 5);
  assert.deepEqual(result.warehouses[0], {
    sellerWarehouseId: null,
    facilityId: 'FAC-1',
    sellerSku: '1901928641',
    quantity: 2
  });
});

test('StockRepositorySellerCenter maps ErrorResponse XML to SellerCenterGetStockError', async () => {
  (sellerCenterClient as unknown as { httpGet: typeof sellerCenterClient.httpGet }).httpGet =
    async () => ({
      status: 200,
      body: `<?xml version="1.0" encoding="UTF-8"?>
<ErrorResponse>
  <Head>
    <RequestAction>GetStock</RequestAction>
    <ErrorType>Sender</ErrorType>
    <ErrorCode>1001</ErrorCode>
    <ErrorMessage>Invalid Seller Sku List: 1901928642</ErrorMessage>
  </Head>
  <Body/>
</ErrorResponse>`
    });

  const repository = new StockRepositorySellerCenter();

  await assert.rejects(async () => repository.getStockBySku('1901928642'), (err: unknown) => {
    assert.ok(err instanceof SellerCenterGetStockError);
    assert.equal(err.errorCode, '1001');
    assert.equal(err.errorMessage, 'Invalid Seller Sku List: 1901928642');
    return true;
  });
});

test('StockRepositorySellerCenter maps an HTTP 400 GetStock ErrorResponse to SellerCenterGetStockError', async () => {
  (sellerCenterClient as unknown as { httpGet: typeof sellerCenterClient.httpGet }).httpGet =
    async () => ({
      status: 400,
      body: `<?xml version="1.0" encoding="UTF-8"?>
<ErrorResponse>
  <Head>
    <RequestAction>GetStock</RequestAction>
    <ErrorType>Sender</ErrorType>
    <ErrorCode>1001</ErrorCode>
    <ErrorMessage>Invalid Seller Sku List: 4704751088</ErrorMessage>
  </Head>
  <Body/>
</ErrorResponse>`
    });

  const repository = new StockRepositorySellerCenter();

  await assert.rejects(async () => repository.getStockBySku('4704751088'), (err: unknown) => {
    assert.ok(err instanceof SellerCenterGetStockError);
    assert.equal(err.requestAction, 'GetStock');
    assert.equal(err.errorType, 'Sender');
    assert.equal(err.errorCode, '1001');
    assert.equal(err.errorMessage, 'Invalid Seller Sku List: 4704751088');
    return true;
  });
});

test('StockRepositorySellerCenter keeps the non-200 error for an HTTP 400 GetStock body without ErrorResponse', async () => {
  (sellerCenterClient as unknown as { httpGet: typeof sellerCenterClient.httpGet }).httpGet =
    async () => ({
      status: 400,
      body: '<html><body>400 Bad Request</body></html>'
    });

  const repository = new StockRepositorySellerCenter();

  await assert.rejects(async () => repository.getStockBySku('4704751088'), (err: unknown) => {
    assert.ok(err instanceof Error);
    assert.equal(err instanceof SellerCenterGetStockError, false);
    assert.equal(err.message, 'SellerCenter GetStock HTTP 400');
    return true;
  });
});

test('StockRepositorySellerCenter keeps the non-200 error for an HTTP 500 GetStock response even with an ErrorResponse body', async () => {
  (sellerCenterClient as unknown as { httpGet: typeof sellerCenterClient.httpGet }).httpGet =
    async () => ({
      status: 500,
      body: `<?xml version="1.0" encoding="UTF-8"?>
<ErrorResponse>
  <Head>
    <RequestAction>GetStock</RequestAction>
    <ErrorType>Sender</ErrorType>
    <ErrorCode>1001</ErrorCode>
    <ErrorMessage>Invalid Seller Sku List: 4704751088</ErrorMessage>
  </Head>
  <Body/>
</ErrorResponse>`
    });

  const repository = new StockRepositorySellerCenter();

  await assert.rejects(async () => repository.getStockBySku('4704751088'), (err: unknown) => {
    assert.ok(err instanceof Error);
    assert.equal(err instanceof SellerCenterGetStockError, false);
    assert.equal(err.message, 'SellerCenter GetStock HTTP 500');
    return true;
  });
});

test('StockRepositorySellerCenter maps a successful empty GetStock response to a typed not-found error', async () => {
  (sellerCenterClient as unknown as { httpGet: typeof sellerCenterClient.httpGet }).httpGet =
    async () => ({
      status: 200,
      body: `<?xml version="1.0" encoding="UTF-8"?>
<SuccessResponse>
  <Body></Body>
</SuccessResponse>`
    });

  const repository = new StockRepositorySellerCenter();

  await assert.rejects(async () => repository.getStockBySku('1901928641'), (err: unknown) => {
    assert.ok(err instanceof SellerCenterStockNotFoundError);
    assert.equal(err.sku, '1901928641');
    return true;
  });
});

test('StockRepositorySellerCenter maps UpdateStock SuccessResponse XML to effective JSON', async () => {
  process.env.SC_GSC_FACILITY_ID = 'GSC-SCBFD321E8A8D71';

  (sellerCenterClient as unknown as { httpPost: typeof sellerCenterClient.httpPost }).httpPost =
    async () => ({
      status: 200,
      body: `<?xml version="1.0" encoding="UTF-8"?>
<SuccessResponse>
  <Head>
    <RequestAction>UpdateStock</RequestAction>
  </Head>
  <Body>
    <Stocks>
      <feed>1c41eff7-89ea-4ef4-b078-48421a90ca08</feed>
    </Stocks>
  </Body>
</SuccessResponse>`
    });

  const repository = new StockRepositorySellerCenter();
  const result = await repository.updateStock({
    sellerSku: '3516192124',
    quantity: 3
  });

  assert.deepEqual(result, {
    success: true,
    status: 'accepted',
    action: 'UpdateStock',
    sellerSku: '3516192124',
    quantity: 3,
    facilityId: 'GSC-SCBFD321E8A8D71',
    feedId: '1c41eff7-89ea-4ef4-b078-48421a90ca08'
  });
});

test('StockRepositorySellerCenter maps UpdateStock ErrorResponse XML to typed error', async () => {
  process.env.SC_GSC_FACILITY_ID = 'GSC-SCBFD321E8A8D71';

  (sellerCenterClient as unknown as { httpPost: typeof sellerCenterClient.httpPost }).httpPost =
    async () => ({
      status: 200,
      body: `<?xml version="1.0" encoding="UTF-8"?>
<ErrorResponse>
  <Head>
    <RequestAction>UpdateStock</RequestAction>
    <ErrorType>Sender</ErrorType>
    <ErrorCode>1001</ErrorCode>
    <ErrorMessage>Invalid Seller Sku List: 3516192124</ErrorMessage>
  </Head>
  <Body/>
</ErrorResponse>`
    });

  const repository = new StockRepositorySellerCenter();

  await assert.rejects(
    async () => repository.updateStock({ sellerSku: '3516192124', quantity: 3 }),
    (err: unknown) => {
      assert.ok(err instanceof SellerCenterUpdateStockError);
      assert.equal(err.errorCode, '1001');
      assert.equal(err.errorMessage, 'Invalid Seller Sku List: 3516192124');
      return true;
    }
  );
});

test('StockRepositorySellerCenter maps FeedStatus SuccessResponse XML to effective JSON', async () => {
  (sellerCenterClient as unknown as { httpGet: typeof sellerCenterClient.httpGet }).httpGet =
    async () => ({
      status: 200,
      body: `<?xml version="1.0" encoding="UTF-8"?>
<SuccessResponse>
  <Body>
    <FeedDetail>
      <Feed>90ffc2f7-99d4-4fb2-b7d4-bfe8e5f7c34c</Feed>
      <Status>Finished</Status>
      <Action>ProductStockUpdate</Action>
      <CreationDate>2026-03-26 23:35:38</CreationDate>
      <UpdatedDate>2026-03-26 23:35:39</UpdatedDate>
      <Source>api</Source>
      <TotalRecords>1</TotalRecords>
      <ProcessedRecords>1</ProcessedRecords>
      <FailedRecords>0</FailedRecords>
    </FeedDetail>
  </Body>
</SuccessResponse>`
    });

  const repository = new StockRepositorySellerCenter();
  const result = await repository.getFeedStatus('90ffc2f7-99d4-4fb2-b7d4-bfe8e5f7c34c');

  assert.equal(result.success, true);
  assert.equal(result.feedId, '90ffc2f7-99d4-4fb2-b7d4-bfe8e5f7c34c');
  assert.equal(result.status, 'Finished');
  assert.equal(result.action, 'ProductStockUpdate');
  assert.equal(result.creationDate, '2026-03-26 23:35:38');
  assert.equal(result.updatedDate, '2026-03-26 23:35:39');
  assert.equal(result.source, 'api');
  assert.equal(result.totalRecords, 1);
  assert.equal(result.processedRecords, 1);
  assert.equal(result.failedRecords, 0);
  assert.equal(result.failureHint, null);
  assert.equal((result.detail as Record<string, unknown>)?.Status, 'Finished');
});

test('StockRepositorySellerCenter maps FeedStatus ErrorResponse XML to typed error', async () => {
  (sellerCenterClient as unknown as { httpGet: typeof sellerCenterClient.httpGet }).httpGet =
    async () => ({
      status: 200,
      body: `<?xml version="1.0" encoding="UTF-8"?>
<ErrorResponse>
  <Head>
    <RequestAction>FeedStatus</RequestAction>
    <ErrorType>Sender</ErrorType>
    <ErrorCode>4040</ErrorCode>
    <ErrorMessage>Feed not found</ErrorMessage>
  </Head>
  <Body/>
</ErrorResponse>`
    });

  const repository = new StockRepositorySellerCenter();

  await assert.rejects(
    async () => repository.getFeedStatus('not-found-feed'),
    (err: unknown) => {
      assert.ok(err instanceof SellerCenterFeedStatusError);
      assert.equal(err.errorCode, '4040');
      assert.equal(err.errorMessage, 'Feed not found');
      return true;
    }
  );
});
