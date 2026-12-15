# Changelog

## 2026-12-15

### Added
- New endpoint `GET /v1/products?offset=&limit=`: reads Seller Center `GetProducts` with `Offset`/`Limit` and returns `{success, offset, limit, total?, products:[{sellerSku, shopSku, status}]}`. Validates `offset` integer `>= 0` (default `0`) and `limit` integer `1..500` (default `500`) with `400`; malformed responses/containers or a product without `SellerSku` return `502` and never a partial page as success.
- New endpoint `GET /v1/stock/pending-units?maxAgeSeconds=N`: one full pending-orders scan aggregated into `{success, complete:true, readAt, scannedOrders, units}` with only SKUs `> 0`; `maxAgeSeconds` integer `0..300` (default `0`). Single-flight shares one in-flight scan across concurrent callers, caches successful snapshots in memory while age `<= maxAgeSeconds`, never caches failures and rejects every waiter with the error.
- Extracted shared `PendingOrdersScanner` used by both the per-SKU pending-units reader and the full snapshot scan, preserving per-SKU behavior.
- Logs for products read count/pagination and snapshot counts, `cacheHit`, `snapshotAgeMs` and `elapsedMs` without API keys or customer data.

### Testing
- Added RED-first tests for `GET /v1/products` contract/validation/fail-closed parsing, `GET /v1/stock/pending-units` contract/validation/single-flight/cache/no-cache-on-error, and shared full-scan fail-closed behavior; verified per-SKU endpoint unchanged.

## 2026-12-14

### Added
- New endpoint `GET /v1/stock/:sku/pending-units`: reads all pending Seller Center orders with paginated `GetOrders`, fetches items via `GetMultipleOrderItems` batches (fallback per-order `GetOrderItems`), filters exact item `Sku` (seller SKU) + item status `pending`, deduplicates by `OrderItemId` and returns complete pending units. Any timeout, upstream error, inconsistent/incomplete pagination or invalid item quantity returns non-2xx with `success:false` and never a partial number.
- Configurable Seller Center HTTP timeout `SC_HTTP_TIMEOUT_MS` (default `20000` ms) applied to every `GET` and `POST` call, with typed `SellerCenterRequestTimeoutError`.

### Fixed
- Pending units fail closed (`502`) on malformed Seller Center responses: `GetOrders` without `SuccessResponse.Body` or `Orders` container, batch `GetMultipleOrderItems` missing a requested order (per-order fallback then error), missing `OrderItems` container, present `Quantity: null`/empty, and items without `Sku` (`invalid_item`, no `ShopSku` alias; real OrderItems carry `Sku`, not `SellerSku`). An absent `Quantity` key still counts as one unit and an explicitly empty `Orders` list still answers `0`.
- `PUT /v1/stock` accepts optional `facilityId`; a value different from `SC_GSC_FACILITY_ID` returns `409` `facility_mismatch` without calling Seller Center. Absent `facilityId` keeps prior behavior.
- `GetDocument` label calls keep a long explicit timeout via `SC_DOCUMENT_TIMEOUT_MS` (default `120000` ms) instead of the 20 s default.

### Changed
- `GET /v1/stock/:sku` no longer converts missing, blank, non-numeric, non-finite, fractional or negative quantities to `0`; it throws `SellerCenterStockQuantityError` and responds `502`. Valid stock responses and the empty-stock `404` behavior remain unchanged.
- Seller Center timeouts on stock reads/updates and pending units map to non-2xx responses (`504` on stock and pending-units endpoints).
- `npm test` expands `dist/tests/*.test.js` explicitly (Node 22 no longer resolves the directory argument) and supplies non-secret local fallbacks for `SC_GSC_FACILITY_ID` and `MONGODB_URI` when unset.

### Testing
- Added RED-first tests for pending-units pagination, exact SKU match, item-status filter, dedupe, invalid item quantities, upstream failures, pagination cap/inconsistency, per-order fallback, stock quantity validation, default GET/POST timeouts, and compatibility of existing `GET /v1/stock/:sku` responses and `404` behavior.

## 2026-04-20

### Fixed
- `POST /v1/status/ready-to-ship`: cuando Seller Center responde `SuccessResponse` sin `Body.Orders.Order`, ahora se interpreta como éxito válido (`ok=true`) con `purchaseOrderId/purchaseOrderNumber = null` en lugar de error `500`.
- Esto evita falsos negativos y reduce reintentos aguas arriba sobre una acción no idempotente.

## 2026-04-19

### Added
- `GET /order/:orderId` ahora expone de forma aditiva:
  - `invoiceRequired` (boolean)
  - `financial.{grandTotal,productTotal,taxAmount,shippingFeeTotal}` (números normalizados)
  - `addressBilling` y `addressShipping` (alias directos para consumo del subscriber ERP).

### Notes
- Cambio backward-compatible: se mantienen `totals` y el resto del contrato previo.

## 2026-04-15

### Added
- New internal endpoint `POST /v1/status/ready-to-ship` to call Seller Center `SetStatusToReadyToShip` with JSON input (`orderItemIds`, `packageId`) and effective JSON output.
- Route wiring for `/v1/status/ready-to-ship` in HTTP server.
- New tests for ready-to-ship flow (use case, repository mapping, controller, route smoke).

### Changed
- Added Seller Center adapter for ready-to-ship using POST `application/x-www-form-urlencoded` with signed URL params and `Format=JSON`.
- Reused existing signing/timestamp/user credentials flow without introducing DB dependencies.

## 2026-03-27

### Added
- New stock read endpoint: `GET /v1/stock/:sku` (Falabella `GetStock` XML mapped to effective JSON).
- New stock update endpoint: `PUT /v1/stock` with JSON body (`sellerSku`, `quantity`) mapped internally to Falabella `UpdateStock` XML.
- New feed status endpoint: `GET /v1/feed/status/:feedId` and alias `GET /v1/fee/status/:feedId` (Falabella `FeedStatus` XML mapped to effective JSON).
- Added required env var for stock update facility mapping: `SC_GSC_FACILITY_ID`.
- Added smoke test report document: `docs/SMOKE-TESTS.md`.

### Changed
- `sellerCenterClient.httpPost` now supports XML request body and extra headers for `UpdateStock`.
- HTTP server route wiring now includes stock and feed v1 endpoints.
- README and architecture docs updated with request/response contracts, status codes, and usage examples.

### Testing
- Automated tests updated and expanded (`npm test`):
  - use cases (`GetStockBySku`, `UpdateStock`, `GetFeedStatus`)
  - controllers (`Stock`, `StockUpdate`, `FeedStatus`)
  - repository XML parsing/mapping (`GetStock`, `UpdateStock`, `FeedStatus`)
  - route-level smoke tests for the new endpoints
- Real smoke checks executed against Seller Center for:
  - `GET /v1/stock/:sku`
  - `PUT /v1/stock`
  - `GET /v1/feed/status/:feedId`
  - `GET /v1/fee/status/:feedId`

## 2026-03-19

### Fixed
- `GetProducts` now sends `Version=1.0` explicitly in `ProductRepositorySellerCenter` to avoid Falabella Seller Center error `E002: Invalid Version` for `/sku/:sku`.
- Added minimal diagnostic context to product warning logs when no product data is returned:
  - `action: "GetProducts"`
  - `requestedVersion: "1.0"`

### Notes
- This was a surgical change scoped only to the product lookup flow.
- No changes were made to other proxy endpoints (`/order`, `/orders`, `/orderItems`, `/label`) or shared Seller Center client/environment config.
- Align ready-to-ship request with Seller Center/Postman behavior by signing `OrderItemIds` and `PackageId` in the URL and also sending them in the x-www-form-urlencoded body.
