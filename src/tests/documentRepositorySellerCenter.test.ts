import test from 'node:test';
import assert from 'node:assert/strict';
import { DocumentRepositorySellerCenter } from '../infrastructure/sellercenter/documentRepositorySellerCenter';
import * as sellerCenterClient from '../infrastructure/sellercenter/sellerCenterClient';
import { env } from '../infrastructure/config/env';

const originalHttpGet = sellerCenterClient.httpGet;
const originalDocumentTimeoutMs = (env as unknown as { scDocumentTimeoutMs?: number })
  .scDocumentTimeoutMs;

const documentXml = `<?xml version="1.0" encoding="UTF-8"?>
<SuccessResponse>
  <Body>
    <Documents>
      <Document>
        <File>JVBERi0xLjQ=</File>
        <MimeType>application/pdf</MimeType>
        <DocumentType>shippingParcel</DocumentType>
      </Document>
    </Documents>
  </Body>
</SuccessResponse>`;

test.afterEach(() => {
  (sellerCenterClient as unknown as { httpGet: typeof sellerCenterClient.httpGet }).httpGet =
    originalHttpGet;
  (env as unknown as { scDocumentTimeoutMs?: number }).scDocumentTimeoutMs =
    originalDocumentTimeoutMs;
});

test('DocumentRepositorySellerCenter uses a long explicit timeout for GetDocument', async () => {
  let receivedOptions: { signal?: AbortSignal; timeoutMs?: number } | undefined;
  (sellerCenterClient as unknown as { httpGet: typeof sellerCenterClient.httpGet }).httpGet =
    async (_url, options) => {
      receivedOptions = options;
      return { status: 200, body: documentXml };
    };

  const repository = new DocumentRepositorySellerCenter();
  const label = await repository.getShippingLabel(['12345']);

  assert.ok(label !== null);
  assert.equal(receivedOptions?.timeoutMs, 120000);
});

test('DocumentRepositorySellerCenter honors the configured document timeout', async () => {
  let receivedOptions: { signal?: AbortSignal; timeoutMs?: number } | undefined;
  (sellerCenterClient as unknown as { httpGet: typeof sellerCenterClient.httpGet }).httpGet =
    async (_url, options) => {
      receivedOptions = options;
      return { status: 200, body: documentXml };
    };
  (env as unknown as { scDocumentTimeoutMs?: number }).scDocumentTimeoutMs = 45000;

  const repository = new DocumentRepositorySellerCenter();
  await repository.getShippingLabel(['12345']);

  assert.equal(receivedOptions?.timeoutMs, 45000);
});
