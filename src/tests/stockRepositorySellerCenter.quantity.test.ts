import test from 'node:test';
import assert from 'node:assert/strict';
import { StockRepositorySellerCenter } from '../infrastructure/sellercenter/stockRepositorySellerCenter';
import * as sellerCenterClient from '../infrastructure/sellercenter/sellerCenterClient';

const originalHttpGet = sellerCenterClient.httpGet;

test.afterEach(() => {
  (sellerCenterClient as unknown as { httpGet: typeof sellerCenterClient.httpGet }).httpGet =
    originalHttpGet;
});

function stockXmlWithWarehouseBody(warehouseBody: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<SuccessResponse>
  <Body>
    <Stocks>
      <SellerWarehouses>
        <Warehouse>
          ${warehouseBody}
        </Warehouse>
      </SellerWarehouses>
    </Stocks>
  </Body>
</SuccessResponse>`;
}

function stubGetStockBody(body: string): void {
  (sellerCenterClient as unknown as { httpGet: typeof sellerCenterClient.httpGet }).httpGet =
    async () => ({ status: 200, body });
}

const invalidQuantityCases: Array<{ name: string; quantityXml: string }> = [
  { name: 'missing', quantityXml: '' },
  { name: 'blank', quantityXml: '<Quantity>   </Quantity>' },
  { name: 'non-numeric', quantityXml: '<Quantity>abc</Quantity>' },
  { name: 'non-finite', quantityXml: '<Quantity>Infinity</Quantity>' },
  { name: 'fractional', quantityXml: '<Quantity>2.5</Quantity>' },
  { name: 'negative', quantityXml: '<Quantity>-1</Quantity>' }
];

for (const invalidCase of invalidQuantityCases) {
  test(`StockRepositorySellerCenter rejects a ${invalidCase.name} stock quantity instead of returning zero`, async () => {
    stubGetStockBody(
      stockXmlWithWarehouseBody(
        `<FacilityID>FAC-1</FacilityID><SellerSku>1901928641</SellerSku>${invalidCase.quantityXml}`
      )
    );

    const repository = new StockRepositorySellerCenter();

    await assert.rejects(
      async () => repository.getStockBySku('1901928641'),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.equal(err.name, 'SellerCenterStockQuantityError');
        return true;
      }
    );
  });
}

test('StockRepositorySellerCenter still accepts an explicit zero stock quantity', async () => {
  stubGetStockBody(
    stockXmlWithWarehouseBody(
      '<FacilityID>FAC-1</FacilityID><SellerSku>1901928641</SellerSku><Quantity>0</Quantity>'
    )
  );

  const repository = new StockRepositorySellerCenter();
  const result = await repository.getStockBySku('1901928641');

  assert.equal(result.totalQuantity, 0);
  assert.equal(result.warehouses[0]?.quantity, 0);
});
