dys-api-fsc/
  src/
    domain/
      orders/
    application/
      use-cases/
    infrastructure/
      config/
      logger/
      sellercenter/
    interfaces/
      http/
        controllers/
        routes/
        server.ts


curl -H "x-api-key: xxxxx" \
  http://localhost:8080/order/1130565543

### GET `/order/:orderId` (enriquecido fiscal/financiero)

`GET /order/:orderId` mantiene compatibilidad del payload actual y agrega:

- `invoiceRequired` (boolean normalizado)
- `financial`:
  - `grandTotal` (number | null)
  - `productTotal` (number | null)
  - `taxAmount` (number | null)
  - `shippingFeeTotal` (number | null)
- `addressBilling` y `addressShipping` (alias directos del payload de direcciones)

  source: https://chatgpt.com/g/g-p-68f4447035d881918c6c1f14de9e7ef6-falabella-seller-center/c/69194008-2a64-8333-8cd0-3be4f14812e1

  npm run dev

### Body limit para SetInvoicePDF

- `HTTP_JSON_BODY_LIMIT` (opcional, default: `15mb`)
- Recomendado para `invoiceDocument` en base64: `15mb` o mayor según tamaño de PDF.

## Endpoint nuevo: Stock por SKU (v1)

### GET `/v1/stock/:sku`

Obtiene stock de Falabella `GetStock` (XML) y responde JSON efectivo.

Ejemplo:

```bash
curl -H "x-api-key: xxxxx" \
  http://localhost:8080/v1/stock/1901928641
```

Respuesta `200`:

```json
{
  "sku": "1901928641",
  "totalQuantity": 2,
  "warehouses": [
    {
      "sellerWarehouseId": null,
      "facilityId": "GSC-SCBFD321E8A8D71",
      "sellerSku": "1901928641",
      "quantity": 2
    }
  ]
}
```

Error mapeado desde FSC `ErrorResponse` (`ErrorCode=1001`), sin importar si Seller Center lo envía con HTTP `200` o `400` (caso real: SKU inexistente responde `400` + `Invalid Seller Sku List`):

```json
{
  "error": "SKU no encontrado en Falabella Seller Center",
  "details": {
    "code": "1001",
    "message": "Invalid Seller Sku List: 1901928642"
  }
}
```

Códigos esperados:
- `200`: stock encontrado
- `400`: SKU inválido (formato)
- `404`: SKU no encontrado en FSC (mapeo `ErrorCode=1001`, mensaje `Invalid Seller Sku List...`, con HTTP `200` o `400` desde Seller Center)
- `502`: error upstream Falabella (otros `ErrorCode`, body no parseable, `5xx`) o cantidad de stock inválida en `GetStock` (faltante, vacía, no numérica, no finita o fraccional)
- `422`: `GetStock` devolvió una cantidad entera negativa: `details.code=negative_stock` y `details.warehouses` con la cantidad de cada bodega (nunca se transforma en `0`)
- `504`: timeout de Seller Center
- `500`: error interno no controlado

### Timeout de llamadas a Seller Center

- `SC_HTTP_TIMEOUT_MS` (opcional, default: `20000`): timeout absoluto en milisegundos para llamadas HTTP `GET` y `POST` a Seller Center. Aplica a las integraciones generales, incluyendo `GetStock`, `GetOrders`, `GetMultipleOrderItems`, `GetOrderItems`, `UpdateStock` y `FeedStatus`.
- `SC_DOCUMENT_TIMEOUT_MS` (opcional, default: `120000`): timeout absoluto para la llamada `GetDocument` (etiqueta/documento de despacho). Se mantiene un timeout largo explícito para no cortar documentos pesados con el default de 20 s.

### GET `/v1/stock/:sku/pending-units`

Obtiene las unidades pendientes de un `sellerSku` desde Seller Center. Lista todas las órdenes en estado `pending` con `GetOrders` paginado (`Limit`/`Offset` hasta una página corta, con tope de páginas), obtiene sus items (`GetMultipleOrderItems` por lotes con fallback a `GetOrderItems` por orden; si un lote omite alguna orden solicitada, esas órdenes se consultan con `GetOrderItems` y si siguen sin resolverse la lectura falla), conserva solo items cuyo `Sku` (SKU del vendedor en el `OrderItem` de Seller Center) es exactamente igual al solicitado y `Status=pending`, deduplica por `OrderItemId` y suma sus cantidades. Requiere `x-api-key`.

Ejemplo:

```bash
curl -H "x-api-key: xxxxx" \
  http://localhost:8080/v1/stock/1901928641/pending-units
```

Respuesta `200`:

```json
{
  "success": true,
  "sellerSku": "1901928641",
  "pendingUnits": 3,
  "items": [
    {
      "orderId": "1001",
      "orderItemId": "9001",
      "quantity": 2
    },
    {
      "orderId": "1002",
      "orderItemId": "9002",
      "quantity": 1
    }
  ],
  "scannedOrders": 2,
  "complete": true,
  "readAt": "2026-12-15T10:00:00.000Z"
}
```

Cualquier fallo (SKU inválido, timeout, error de Seller Center, respuesta sin `Body`/`Orders`/`OrderItems`, paginación incompleta o inconsistente, item sin `Sku` o cantidad inválida de un item) responde non-2xx y nunca devuelve un número parcial ni `complete:false` con `pendingUnits`:

```json
{
  "success": false,
  "error": "upstream_error",
  "message": "Seller Center GetOrders HTTP 500"
}
```

Códigos esperados:
- `200`: lectura completa
- `400`: SKU inválido (formato), `error=invalid_sku`
- `502`: error upstream, paginación incompleta/inconsistente, cantidad inválida o item inválido (`upstream_error`, `incomplete_pagination`, `inconsistent_pagination`, `invalid_quantity`, `invalid_item`)
- `504`: timeout de Seller Center (`upstream_timeout`)
- `500`: error interno no controlado (`internal_error`)

Cada `OrderItem` de Seller Center es una unidad: un ítem sin la clave `Quantity` cuenta 1; un `Quantity` presente (incluido `null` o elemento vacío) debe ser entero positivo o la respuesta es `invalid_quantity`. Un item sin `Sku` falla con `invalid_item` (nunca se usa `ShopSku` como alias). Los `OrderItem` reales no traen `SellerSku`.

### GET `/v1/stock/pending-units`

Devuelve un snapshot agregado de unidades pendientes para todos los `sellerSku` a partir de **un solo** escaneo completo de órdenes `pending` (mismas reglas fail-closed que `GET /v1/stock/:sku/pending-units`: `Sku` exacto, `Status=pending`, dedupe por `OrderItemId`, `Quantity` ausente = 1, contenedores inválidos fallan). Single-flight: llamadas concurrentes comparten un mismo escaneo; el snapshot exitoso se cachea en memoria y se sirve mientras su edad sea `<= maxAgeSeconds`; los errores nunca se cachean y todos los waiters reciben el error. Requiere `x-api-key`.

Query params:
- `maxAgeSeconds` (opcional, entero `0..300`, default `0` = lectura fresca). Fuera de rango o no entero responde `400`.

Ejemplo:

```bash
curl -H "x-api-key: xxxxx" \
  http://localhost:8080/v1/stock/pending-units?maxAgeSeconds=180
```

Respuesta `200`:

```json
{
  "success": true,
  "complete": true,
  "readAt": "2026-12-15T10:00:00.000Z",
  "scannedOrders": 33,
  "units": {
    "4098192746": 2,
    "1543210283": 3
  }
}
```

Solo se incluyen SKUs con unidades pendientes `> 0` (un SKU ausente equivale a `0`). Códigos esperados:
- `200`: snapshot completo
- `400`: `maxAgeSeconds` inválido (`error=invalid_max_age_seconds`)
- `502`: error upstream o respuesta/paginación/items inválidos (mismos códigos que el endpoint por SKU)
- `504`: timeout de Seller Center (`upstream_timeout`)
- `500`: error interno no controlado (`internal_error`)

Logs: `scannedOrders`, `skusWithPendingUnits`, `totalPendingUnits`, `cacheHit`, `snapshotAgeMs` y `elapsedMs`; nunca API keys ni datos de cliente.

### GET `/v1/products`

Lista el catálogo de Falabella desde Seller Center `GetProducts` con `Offset`/`Limit`. Requiere `x-api-key`.

Query params:
- `offset` (opcional, entero `>= 0`, default `0`)
- `limit` (opcional, entero `1..500`, default `500`)

Ejemplo:

```bash
curl -H "x-api-key: xxxxx" \
  "http://localhost:8080/v1/products?offset=0&limit=500"
```

Respuesta `200`:

```json
{
  "success": true,
  "offset": 0,
  "limit": 500,
  "products": [
    {
      "sellerSku": "4098192746",
      "shopSku": "155109315",
      "status": "active",
      "name": "Collar Katseye Pop Star Academy"
    }
  ]
}
```

`name` es el nombre del producto (`Name` de GetProducts, misma llamada) y se omite cuando Seller Center no lo entrega. La última página trae menos de `limit` productos (puede ser vacía). `total` es opcional y solo se incluye si Seller Center lo entrega. Cualquier respuesta malformada (sin `SuccessResponse.Body`, sin contenedor `Products`) o un producto sin `SellerSku` responde `502` y nunca devuelve una página parcial como exitosa.

Códigos esperados:
- `200`: página leída correctamente
- `400`: `offset` o `limit` inválido (`invalid_offset` / `invalid_limit`)
- `502`: error upstream o respuesta malformada (`upstream_error` / `malformed_response`)
- `504`: timeout de Seller Center (`upstream_timeout`)
- `500`: error interno no controlado (`internal_error`)

### PUT `/v1/stock`

Actualiza stock de un SKU en Falabella (`UpdateStock`) con body JSON local, internamente transformado a XML.

Body (el `facilityId` es opcional; si se envía debe coincidir con `SC_GSC_FACILITY_ID`):

```json
{
  "sellerSku": "3516192124",
  "quantity": 3,
  "facilityId": "GSC-SCBFD321E8A8D71"
}
```

Respuesta `200`:

```json
{
  "success": true,
  "status": "accepted",
  "action": "UpdateStock",
  "sellerSku": "3516192124",
  "quantity": 3,
  "facilityId": "GSC-SCBFD321E8A8D71",
  "feedId": "1c41eff7-89ea-4ef4-b078-48421a90ca08"
}
```

Variable de entorno requerida:
- `SC_GSC_FACILITY_ID` (ejemplo: `GSC-SCBFD321E8A8D71`)

Códigos esperados:
- `200`: update aceptado por FSC (retorna `feedId`)
- `400`: `sellerSku` o `quantity` inválidos
- `404`: SKU no encontrado en FSC (mapeo `ErrorCode=1001`)
- `409`: `facilityId` enviado en el body distinto de `SC_GSC_FACILITY_ID` (`{"success":false,"error":"facility_mismatch","message":"..."}`), sin llamar a Seller Center
- `502`: error upstream Falabella
- `500`: error interno no controlado

### GET `/v1/feed/status/:feedId`

Consulta el estado detallado de un `feed` en Falabella (`FeedStatus`).

Ejemplo:

```bash
curl -H "x-api-key: xxxxx" \
  http://localhost:8080/v1/feed/status/90ffc2f7-99d4-4fb2-b7d4-bfe8e5f7c34c
```

También disponible alias:
- `GET /v1/fee/status/:feedId`

Respuesta `200`:

```json
{
  "success": true,
  "feedId": "90ffc2f7-99d4-4fb2-b7d4-bfe8e5f7c34c",
  "status": "Finished",
  "action": "ProductStockUpdate",
  "creationDate": "2026-03-26 23:35:38",
  "updatedDate": "2026-03-26 23:35:39",
  "source": "api",
  "totalRecords": 1,
  "processedRecords": 1,
  "failedRecords": 0
}
```

Códigos esperados:
- `200`: feed encontrado
- `400`: `feedId` inválido (formato)
- `404`: feed no encontrado en FSC
- `502`: error upstream Falabella
- `500`: error interno no controlado

### POST `/v1/status/ready-to-ship`

Marca una orden como **Ready to Ship** en Falabella (`SetStatusToReadyToShip`).

Body:

```json
{
  "orderItemIds": [163398544],
  "packageId": "PKG00002CZXL5"
}
```

Nota técnica:
- El adapter Seller Center firma la URL con `OrderItemIds` y `PackageId` y además los envía en body `application/x-www-form-urlencoded`, alineado con el request validado en Postman para `SetStatusToReadyToShip`.

Respuesta `200`:

```json
{
  "ok": true,
  "action": "SetStatusToReadyToShip",
  "purchaseOrderId": "1150140518",
  "purchaseOrderNumber": "3231960534"
}
```

Nota de robustez:
- Seller Center puede responder `SuccessResponse` sin `Orders.Order`.
- En ese caso, este servicio lo considera éxito válido y retorna:
  - `ok: true`
  - `purchaseOrderId: null`
  - `purchaseOrderNumber: null`

Error funcional FSC `400`:

```json
{
  "ok": false,
  "action": "SetStatusToReadyToShip",
  "errorCode": "20",
  "errorMessage": "E020: \"163398544\" Invalid Order Item ID"
}
```

Códigos esperados:
- `200`: operación aceptada por FSC
- `400`: validación local o error funcional FSC
- `502`: error upstream Falabella
- `500`: error interno no controlado

## Tests

```bash
npm test
```

Registro de smoke tests reales:
- `docs/SMOKE-TESTS.md`

## POST `/v1/invoices/pdf`

Sube boleta/factura en PDF a Seller Center usando `SetInvoicePDF` (JSON firmado por headers).

Body esperado:

```json
{
  "orderItemIds": ["164027299"],
  "invoiceNumber": "8481",
  "invoiceDate": "2026-04-22",
  "invoiceType": "BOLETA",
  "operatorCode": "FACL",
  "invoiceDocumentFormat": "pdf",
  "invoiceDocument": "<base64>"
}
```

Respuesta éxito:

```json
{
  "ok": true,
  "action": "SetInvoicePDF",
  "requestId": "123456789",
  "alreadyExists": false,
  "message": "Invoice PDF uploaded"
}
```

Caso convergente (`E004 Invoice already exists`):

```json
{
  "ok": true,
  "action": "SetInvoicePDF",
  "requestId": "123456789",
  "alreadyExists": true,
  "message": "Invoice already exists"
}
```


### GET `/sku/:sku` incluye IDs de categoría

Además de `category` (texto), ahora retorna:
- `primaryCategoryId` (string)
- `categoryId` (string, alias compat)

Ambos salen de `PrimaryCategoryId` de Falabella `GetProducts`.
