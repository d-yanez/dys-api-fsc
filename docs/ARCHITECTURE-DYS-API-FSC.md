📘 ARCHITECTURE-DYS-API-FSC.md
DYS-API-FSC — Arquitectura y Convenciones

Este documento define la arquitectura, reglas, estándares y patrones obligatorios para el servicio dys-api-fsc, actuando como un BFF (Backend for Frontend) que integra Falabella Seller Center (FSC) con otros servicios internos.

Su propósito es mantener consistencia, orden, mantenibilidad y escalabilidad en todas las implementaciones presentes y futuras.

🏛️ 1. Arquitectura General — Clean Architecture

El proyecto sigue la estructura basada en Clean Architecture, con 5 capas principales:

src/
  config/            → Variables de entorno, configuración global.
  shared/            → Herramientas transversales (logger, utils, helpers).
  domain/            → Entidades de dominio y contratos (interfaces).
  application/       → Casos de uso (reglas de negocio).
  infrastructure/    → Adaptadores externos (HTTP FSC, DB, mappers).
  interfaces/        → Controladores HTTP, rutas, middlewares.

1.1 Regla fundamental

Las capas solo dependen hacia adentro, nunca hacia afuera:

interfaces → application

application → domain

domain → (sin dependencias)

infrastructure → application / domain (solo por interfaces)

📦 2. Dominio (Domain Layer)

Contiene:

Entities: modelos puros sin lógica de infraestructura.

Repositories (interfaces): contratos abstractos para obtener/guardar datos.

Value Objects cuando corresponde.

❗ Regla:
No incluir nada propio de HTTP, FSC, Express, PDF, buffers, ni JSON específicos.

⚙️ 3. Aplicación (Application Layer)

Contiene:

Use Cases: lógica de negocio orquestada.

DTOs: Entrada/salida del caso de uso.

Servicios específicos (si no pertenecen a infraestructura).

❗ Reglas:

No deben saber de Express, Request, Response, headers, etc.

No deben conocer detalles de FSC, solo el repositorio.

Validaciones van aquí (cuando aplican al flujo).

🌐 4. Infraestructura (Infrastructure Layer)

Contiene:

Adaptadores HTTP hacia FSC.

Repositorios concretos que implementan los contratos del dominio.

Mappers de estructuras FSC → Domain → Application.

❗ Reglas:

Aquí se manejan errores HTTP externos.

Nunca retornar respuestas crudas del servicio externo hacia el controller.

Mapper obligatorio (transformar objetos externos a dominio o DTOs internos).

🖥️ 5. Interfaces (Controllers / Routes)

Entrada/salida del sistema vía HTTP.

Aquí se usan: Express, headers, query params, files, etc.

Filtro de campos (Partial Response Pattern).

Envío de PDF, buffers o JSON.

❗ Regla de oro:
Los controladores solo llaman un caso de uso y formatean la respuesta. Nada de lógica de negocio.

📄 6. Reglas Especiales para Endpoints PDF / Archivos

Los endpoints que devuelven archivos NO deben pasar por el filtrado JSON (Partial Response Pattern).

Ejemplo:
GET /label/order/:orderId

Reglas:

Devuelven buffer

Setean Content-Type y Content-Disposition

No pasan por helpers JSON

No usan fields ni pickFields

🧰 7. Patrón Partial Response / Sparse Fieldsets (JSON)

Este patrón debe aplicarse globalmente pero solo para JSON.

7.1 Utilitario global

Archivo obligatorio:

src/shared/utils/pickFields.ts


Debe:

Recibir un objeto o lista

Filtrar campos según fields=id,name

Si no se envía fields, retorna el JSON completo

No fallar si un campo no existe

7.2 Aplicación en endpoints

En los controllers JSON usar un helper:

import { applyFieldFilter } from "../../shared/utils/applyFieldFilter";
return sendJson(res, applyFieldFilter(result, req.query.fields));

7.3 No aplicarlo en:

PDFs

Buffers

Streams

Archivos generados

🧾 8. Logging

Usar logger centralizado:

src/infrastructure/logger/logger.ts


Reglas:

Logs del controller deben incluir:

endpoint

params

errores

traceId si existe

No exponer API keys

No loggear objetos gigantes innecesarios

No loggear buffers o PDFs

🔒 9. Errores y Manejo de Excepciones

Manejar errores controlados en casos de uso.

En infraestructura, convertir errores externos a errores internos entendibles.

En controllers:

404 cuando aplique

400 para errores de validación

500 para errores no controlados

Middleware obligatorio:

errorHandler.ts

🔐 10. Seguridad Básica

Validar x-api-key cuando corresponda.

Sanitizar parámetros básicos.

No exponer detalles internos en respuestas 500.

🧱 11. Convenciones de Código (TypeScript)

Todo estrictamente tipado (strict: true).

No usar any excepto casos extremos justificados.

Repositorios deben implementar interfaces del dominio.

Use Cases terminan en UseCase.

Controladores terminan en Controller.

Rutas en /interfaces/http/routes/*.ts.

🚀 12. Evolución del Proyecto

Las nuevas funcionalidades deben:

Seguir esta arquitectura.

Mantener el filtrado de campos para JSON.

Mantener consistencia en logging y manejo de errores.

Respetar la separación de capas.

🧠 13. Regla final

No mezclar capas. No duplicar lógica. No introducir lógica de negocio en controllers o infraestructura. Todo flujo de negocio va en la capa application.
---

## 14. Endpoint Versionado de Stock (`/v1/stock/:sku`)

Objetivo:
- Consultar stock por `sellerSku` en Falabella (`GetStock`) y exponer JSON efectivo.

Contrato HTTP:
- `GET /v1/stock/:sku`

Respuesta:
- `sku`
- `totalQuantity`
- `warehouses[]` con `sellerWarehouseId`, `facilityId`, `sellerSku`, `quantity`.

Reglas del request FSC:
- Para `GetStock`, enviar `Version=1.0` explícita en el request firmado.
- Enviar el SKU con la clave exacta `SellerSku`; no usar `SellerSku[0]` ni `SellerSku[]`.

Mapeo de errores FSC:
- Si FSC retorna `ErrorResponse` con `ErrorCode=1001` y mensaje `Invalid Seller Sku List...`, responder `404` (tanto si Seller Center responde HTTP `200` como HTTP `400`).
- Cualquier otro estado no `200` (otro `ErrorCode`, body no parseable, `5xx`) responde `502`.
- Una cantidad de stock faltante, vacía, no numérica, no finita o fraccional lanza `SellerCenterStockQuantityError` y responde `502` (nunca se transforma silenciosamente en `0`).
- Una cantidad entera negativa, con todas las bodegas legibles, lanza `SellerCenterNegativeStockError` y responde `422` con `details.code=negative_stock` y `details.warehouses`; el log de error incluye las mismas bodegas.
- Timeout de Seller Center responde `504`.
- Errores upstream no mapeados: `502`.
- Errores internos inesperados: `500`.

Timeout Seller Center:
- `sellerCenterClient` aplica un timeout absoluto configurable con `SC_HTTP_TIMEOUT_MS` (default `20000` ms) a todo request `GET` y `POST` hacia Seller Center. Al expirar lanza `SellerCenterRequestTimeoutError`; no se agregan retries.
- La llamada `GetDocument` (etiqueta/documento de despacho) usa un timeout explícito largo configurable con `SC_DOCUMENT_TIMEOUT_MS` (default `120000` ms), para no heredar el default corto de 20 s.

Testing mínimo obligatorio:
- Unit tests de parseo XML (`SuccessResponse` y `ErrorResponse`).
- Unit tests de controller (`400/404/502`).
- Smoke test HTTP del endpoint sin pegar a FSC real.

Update stock:
- `PUT /v1/stock`
- Body JSON: `sellerSku`, `quantity`, y `facilityId` opcional.
- Si `facilityId` está presente y no coincide con `SC_GSC_FACILITY_ID`, responde `409` con `{"success":false,"error":"facility_mismatch","message":"..."}` sin llamar a Seller Center. Si está ausente, el comportamiento no cambia.
- En infraestructura se transforma a XML `UpdateStock`.
- `GSCFacilityId` debe salir de `SC_GSC_FACILITY_ID` (env obligatoria).
- Respuesta efectiva: `success`, `status`, `action`, `sellerSku`, `quantity`, `facilityId`, `feedId`.

Feed status:
- `GET /v1/feed/status/:feedId` (alias: `GET /v1/fee/status/:feedId`)
- Consulta `FeedStatus` en Falabella con `FeedID`.
- Respuesta efectiva: `success`, `feedId`, `status`, `action`, `creationDate`, `updatedDate`, `source`, `totalRecords`, `processedRecords`, `failedRecords`.

Pending units:
- `GET /v1/stock/:sku/pending-units`
- Lista todas las órdenes `pending` con `GetOrders` paginado (`Limit`/`Offset` hasta una página corta y con tope de páginas; paginación incompleta o inconsistente falla).
- Una respuesta de `GetOrders` sin `SuccessResponse.Body` o sin contenedor `Orders`, o de items sin contenedor `OrderItems`/`Body`, falla con `upstream_error` (`502`); una lista `Orders` vacía explícita sigue siendo `0` válido.
- Obtiene items con `GetMultipleOrderItems` por lotes (`OrderIdList`). Si el lote omite alguna orden solicitada, consulta esas órdenes con `GetOrderItems`; si siguen sin resolverse o fallan, la lectura falla (`502`) y nunca devuelve `complete:true`.
- Filtra `Sku` (SKU del vendedor en el `OrderItem`; los ítems reales no traen `SellerSku`) exactamente igual al solicitado y `Status=pending`; un item sin `Sku` falla con `invalid_item` (`502`) y nunca se matchea usando `ShopSku`. Deduplica por `OrderItemId`.
- Un item sin la clave `Quantity` cuenta 1 unidad; un `Quantity` presente (incluido `null` o elemento vacío) debe ser entero positivo o falla con `invalid_quantity` (`502`).
- Respuesta `200`: `success`, `sellerSku`, `pendingUnits`, `items[{orderId,orderItemId,quantity}]`, `scannedOrders`, `complete:true`, `readAt` (RFC3339).
- Cualquier fallo responde non-2xx con `success:false`, `error`, `message`; nunca `complete:false` con un número. Códigos `502`: `upstream_error`, `incomplete_pagination`, `inconsistent_pagination`, `invalid_quantity`, `invalid_item`.

Pending units snapshot (all SKUs):
- `GET /v1/stock/pending-units?maxAgeSeconds=N`
- `N` entero `0..300` (default `0` = fresco); inválido responde `400` `invalid_max_age_seconds`.
- Un solo escaneo completo de órdenes `pending` compartido por el scanner extraído (`PendingOrdersScanner`) y agregado por `sellerSku`; mismas reglas fail-closed que el endpoint por SKU.
- Single-flight: llamadas concurrentes comparten el escaneo en vuelo. Snapshot exitoso cacheado en memoria mientras `age <= N`; fallos nunca se cachean y todos los waiters reciben el error.
- Respuesta `200`: `success`, `complete:true`, `readAt` (RFC3339), `scannedOrders`, `units` (solo SKUs `> 0`).
- Logs con conteos (`scannedOrders`, `skusWithPendingUnits`, `totalPendingUnits`), `cacheHit`, `snapshotAgeMs` y `elapsedMs`, sin API keys ni datos de cliente.

Products catalog:
- `GET /v1/products?offset=&limit=`
- `offset` entero `>= 0` (default `0`), `limit` entero `1..500` (default `500`); inválido responde `400`.
- Lee Seller Center `GetProducts` con `Offset`/`Limit` y mapea `sellerSku`, `shopSku`, `status`.
- Respuesta `200`: `success`, `offset`, `limit`, `total?`, `products[{sellerSku,shopSku,status}]`.
- Respuesta malformada (sin `SuccessResponse.Body` o sin contenedor `Products`) o producto sin `SellerSku` falla con `502` (`malformed_response`), nunca una página parcial exitosa.
- Logs con conteo de productos leídos y `elapsedMs`, sin API keys ni datos de cliente.

Ready to ship status:
- `POST /v1/status/ready-to-ship`
- Body JSON: `orderItemIds[]`, `packageId`.
- No consulta Mongo/DB ni resuelve datos aguas arriba; solo valida, firma, invoca Seller Center y transforma respuesta.
- Integración con `SetStatusToReadyToShip` usando POST `application/x-www-form-urlencoded` y `Format=JSON`.
- Respuesta efectiva:
  - éxito: `ok`, `action`, `purchaseOrderId`, `purchaseOrderNumber`
  - error: `ok`, `action`, `errorCode`, `errorMessage`
