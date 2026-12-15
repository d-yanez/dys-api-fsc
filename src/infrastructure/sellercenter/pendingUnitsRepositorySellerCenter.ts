import { XMLParser } from 'fast-xml-parser';
import {
  PendingUnitItem,
  PendingUnitsRepository,
  PendingUnitsSnapshot
} from '../../domain/stocks/pendingUnits';
import {
  buildSignedUrl,
  httpGet,
  SellerCenterRequestTimeoutError
} from './sellerCenterClient';
import { logger } from '../logger/logger';

type PendingUnitsStage = 'GetOrders' | 'GetMultipleOrderItems' | 'GetOrderItems' | 'map';

export type PendingUnitsErrorCode =
  | 'upstream_error'
  | 'incomplete_pagination'
  | 'inconsistent_pagination'
  | 'invalid_quantity';

export class SellerCenterPendingUnitsError extends Error {
  constructor(
    message: string,
    public readonly code: PendingUnitsErrorCode,
    public readonly stage: PendingUnitsStage,
    public readonly status?: number
  ) {
    super(message);
    this.name = 'SellerCenterPendingUnitsError';
  }
}

export interface PendingUnitsRepositorySellerCenterOptions {
  pageSize?: number;
  maxPages?: number;
  itemBatchSize?: number;
}

const DEFAULT_PAGE_SIZE = 100;
const DEFAULT_MAX_PAGES = 50;
const DEFAULT_ITEM_BATCH_SIZE = 50;

interface ParsedFscErrorResponse {
  requestAction?: string;
  errorType?: string;
  errorCode?: string;
  errorMessage?: string;
}

interface RawPendingItem {
  item: Record<string, unknown>;
  fallbackOrderId?: string;
}

type ParsedResponseRoot = Record<string, unknown>;

function resolvePositiveInteger(
  value: number | undefined,
  fallback: number,
  name: string
): number {
  if (value === undefined) {
    return fallback;
  }
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`Invalid ${name}`);
  }
  return value;
}

function toTrimmedStringOrNull(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === 'object') {
    return null;
  }
  const str = String(value).trim();
  return str.length > 0 ? str : null;
}

function parseErrorResponse(parsed: unknown): ParsedFscErrorResponse | null {
  const root = parsed as {
    ErrorResponse?: {
      Head?: {
        RequestAction?: unknown;
        ErrorType?: unknown;
        ErrorCode?: unknown;
        ErrorMessage?: unknown;
      };
    };
  };

  const head = root?.ErrorResponse?.Head;
  if (!head) {
    return null;
  }

  return {
    requestAction: toTrimmedStringOrNull(head.RequestAction) ?? undefined,
    errorType: toTrimmedStringOrNull(head.ErrorType) ?? undefined,
    errorCode: toTrimmedStringOrNull(head.ErrorCode) ?? undefined,
    errorMessage: toTrimmedStringOrNull(head.ErrorMessage) ?? undefined
  };
}

function toArray<T>(value: T | T[]): T[] {
  return Array.isArray(value) ? value : [value];
}

function isSellerCenterTimeoutError(err: unknown): boolean {
  return (
    err instanceof SellerCenterRequestTimeoutError ||
    (err instanceof Error && err.name === 'SellerCenterRequestTimeoutError')
  );
}

function invalidQuantityError(reason: string): SellerCenterPendingUnitsError {
  return new SellerCenterPendingUnitsError(
    `Invalid pending item quantity: ${reason}`,
    'invalid_quantity',
    'GetOrderItems'
  );
}

function parsePendingItemQuantity(item: Record<string, unknown>): number {
  const raw = item.Quantity ?? item.ItemQuantity;

  // Seller Center returns one OrderItem per unit and production GetMultipleOrderItems
  // responses carry no Quantity element, so an absent quantity is one unit. A
  // quantity that is present must still be a valid positive integer.
  if (raw === null || raw === undefined) {
    return 1;
  }

  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) {
      throw invalidQuantityError('non-finite');
    }
    if (raw < 0) {
      throw invalidQuantityError('negative');
    }
    if (!Number.isInteger(raw)) {
      throw invalidQuantityError('fractional');
    }
    if (raw === 0) {
      throw invalidQuantityError('zero');
    }
    return raw;
  }

  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed.length === 0) {
      throw invalidQuantityError('blank');
    }
    const parsed = Number(trimmed);
    if (Number.isNaN(parsed)) {
      throw invalidQuantityError('non-numeric');
    }
    if (!Number.isFinite(parsed)) {
      throw invalidQuantityError('non-finite');
    }
    if (parsed < 0) {
      throw invalidQuantityError('negative');
    }
    if (!Number.isInteger(parsed)) {
      throw invalidQuantityError('fractional');
    }
    if (parsed === 0) {
      throw invalidQuantityError('zero');
    }
    return parsed;
  }

  throw invalidQuantityError('non-numeric');
}

export class PendingUnitsRepositorySellerCenter implements PendingUnitsRepository {
  private readonly xmlParser: XMLParser;
  private readonly pageSize: number;
  private readonly maxPages: number;
  private readonly itemBatchSize: number;

  constructor(options?: PendingUnitsRepositorySellerCenterOptions) {
    this.xmlParser = new XMLParser({
      ignoreAttributes: false,
      attributeNamePrefix: '',
      trimValues: true
    });
    this.pageSize = resolvePositiveInteger(options?.pageSize, DEFAULT_PAGE_SIZE, 'pageSize');
    this.maxPages = resolvePositiveInteger(options?.maxPages, DEFAULT_MAX_PAGES, 'maxPages');
    this.itemBatchSize = resolvePositiveInteger(
      options?.itemBatchSize,
      DEFAULT_ITEM_BATCH_SIZE,
      'itemBatchSize'
    );
  }

  async getPendingUnitsBySku(sku: string): Promise<PendingUnitsSnapshot> {
    const startedAt = Date.now();
    let pages = 0;
    let scannedOrders = 0;

    try {
      const orderIds: string[] = [];
      const seenOrderIds = new Set<string>();

      for (let page = 0; page < this.maxPages; page++) {
        const offset = page * this.pageSize;
        const orders = await this.fetchPendingOrdersPage(offset);
        pages += 1;

        for (const order of orders) {
          const orderNode = order as Record<string, unknown>;
          const orderId = toTrimmedStringOrNull(orderNode.OrderId);
          if (!orderId) {
            throw new SellerCenterPendingUnitsError(
              'Pending order is missing OrderId',
              'inconsistent_pagination',
              'GetOrders'
            );
          }
          if (seenOrderIds.has(orderId)) {
            throw new SellerCenterPendingUnitsError(
              `Duplicate order ${orderId} while paginating pending orders`,
              'inconsistent_pagination',
              'GetOrders'
            );
          }
          seenOrderIds.add(orderId);
          orderIds.push(orderId);
          scannedOrders += 1;
        }

        if (orders.length < this.pageSize) {
          const items = await this.resolvePendingItems(sku, orderIds);
          const pendingUnits = items.reduce((sum, item) => sum + item.quantity, 0);
          const elapsedMs = Date.now() - startedAt;

          logger.info(
            {
              outcome: 'complete',
              sellerSku: sku,
              scannedOrders,
              matchedItems: items.length,
              pendingUnits,
              pages,
              elapsedMs
            },
            '✅ Pending units read complete'
          );

          return {
            sellerSku: sku,
            pendingUnits,
            items,
            scannedOrders
          };
        }
      }

      throw new SellerCenterPendingUnitsError(
        'Pending units scan incomplete: max pages exceeded',
        'incomplete_pagination',
        'GetOrders'
      );
    } catch (err: unknown) {
      logger.error(
        {
          outcome: 'error',
          sellerSku: sku,
          pages,
          scannedOrders,
          elapsedMs: Date.now() - startedAt,
          errorType: err instanceof Error ? err.name : typeof err,
          errorCode:
            err instanceof SellerCenterPendingUnitsError
              ? err.code
              : isSellerCenterTimeoutError(err)
                ? 'upstream_timeout'
                : 'unexpected'
        },
        '❌ Pending units read failed'
      );
      throw err;
    }
  }

  private async fetchPendingOrdersPage(offset: number): Promise<Record<string, unknown>[]> {
    const { url } = buildSignedUrl({
      Action: 'GetOrders',
      Version: '1.0',
      Status: 'pending',
      Limit: this.pageSize,
      Offset: offset
    });

    const { status, body } = await httpGet(url);

    if (status !== 200) {
      throw new SellerCenterPendingUnitsError(
        `Seller Center GetOrders HTTP ${status}`,
        'upstream_error',
        'GetOrders',
        status
      );
    }

    const parsed = this.parseResponseBody(body, 'GetOrders');
    const success = this.requireSuccessResponse(parsed, 'GetOrders');
    const root = success as {
      Body?: { Orders?: { Order?: unknown } };
    };
    const ordersNode = root?.Body?.Orders?.Order;

    if (ordersNode === null || ordersNode === undefined) {
      return [];
    }

    const orders = (Array.isArray(ordersNode) ? ordersNode : [ordersNode]) as Record<
      string,
      unknown
    >[];
    if (orders.length > this.pageSize) {
      throw new SellerCenterPendingUnitsError(
        'Seller Center GetOrders returned more orders than requested Limit',
        'inconsistent_pagination',
        'GetOrders'
      );
    }

    return orders;
  }

  private async resolvePendingItems(
    sku: string,
    orderIds: string[]
  ): Promise<PendingUnitItem[]> {
    if (orderIds.length === 0) {
      return [];
    }

    const rawItems = await this.fetchItemsForOrders(orderIds);
    const itemsById = new Map<string, PendingUnitItem>();

    for (const rawItem of rawItems) {
      const item = rawItem.item;
      const sellerSku =
        item.SellerSku !== null && item.SellerSku !== undefined
          ? String(item.SellerSku)
          : item.Sku !== null && item.Sku !== undefined
            ? String(item.Sku)
            : null;

      if (sellerSku !== sku) {
        continue;
      }

      const status = toTrimmedStringOrNull(item.Status ?? item.OrderItemStatus);
      if (status === null || status.toLowerCase() !== 'pending') {
        continue;
      }

      const orderItemId = toTrimmedStringOrNull(item.OrderItemId);
      if (!orderItemId) {
        throw new SellerCenterPendingUnitsError(
          'Pending item is missing OrderItemId',
          'upstream_error',
          'map'
        );
      }

      const orderId =
        toTrimmedStringOrNull(item.OrderId) ?? toTrimmedStringOrNull(rawItem.fallbackOrderId);
      if (!orderId) {
        throw new SellerCenterPendingUnitsError(
          'Pending item is missing OrderId',
          'upstream_error',
          'map'
        );
      }

      const quantity = parsePendingItemQuantity(item);

      if (itemsById.has(orderItemId)) {
        continue;
      }

      itemsById.set(orderItemId, {
        orderId,
        orderItemId,
        quantity
      });
    }

    return [...itemsById.values()];
  }

  private async fetchItemsForOrders(orderIds: string[]): Promise<RawPendingItem[]> {
    const collected: RawPendingItem[] = [];

    for (let start = 0; start < orderIds.length; start += this.itemBatchSize) {
      const batch = orderIds.slice(start, start + this.itemBatchSize);

      try {
        const batchItems = await this.fetchMultipleOrderItems(batch);
        for (const item of batchItems) {
          collected.push({ item });
        }
      } catch (err: unknown) {
        if (isSellerCenterTimeoutError(err)) {
          throw err;
        }

        logger.warn(
          {
            outcome: 'fallback_per_order',
            stage: 'GetMultipleOrderItems',
            batchSize: batch.length
          },
          '⚠️ GetMultipleOrderItems failed; falling back to GetOrderItems per order'
        );

        for (const orderId of batch) {
          const items = await this.fetchOrderItems(orderId);
          for (const item of items) {
            collected.push({ item, fallbackOrderId: orderId });
          }
        }
      }
    }

    return collected;
  }

  private async fetchMultipleOrderItems(orderIds: string[]): Promise<Record<string, unknown>[]> {
    const { url } = buildSignedUrl({
      Action: 'GetMultipleOrderItems',
      Version: '1.0',
      OrderIdList: `[${orderIds.join(',')}]`
    });

    const { status, body } = await httpGet(url);

    if (status !== 200) {
      throw new SellerCenterPendingUnitsError(
        `Seller Center GetMultipleOrderItems HTTP ${status}`,
        'upstream_error',
        'GetMultipleOrderItems',
        status
      );
    }

    const parsed = this.parseResponseBody(body, 'GetMultipleOrderItems');
    const success = this.requireSuccessResponse(parsed, 'GetMultipleOrderItems');
    return this.extractOrderItems(success, 'GetMultipleOrderItems');
  }

  private async fetchOrderItems(orderId: string): Promise<Record<string, unknown>[]> {
    const { url } = buildSignedUrl({
      Action: 'GetOrderItems',
      Version: '1.0',
      OrderId: orderId
    });

    const { status, body } = await httpGet(url);

    if (status !== 200) {
      throw new SellerCenterPendingUnitsError(
        `Seller Center GetOrderItems HTTP ${status}`,
        'upstream_error',
        'GetOrderItems',
        status
      );
    }

    const parsed = this.parseResponseBody(body, 'GetOrderItems');
    const success = this.requireSuccessResponse(parsed, 'GetOrderItems');
    return this.extractOrderItems(success, 'GetOrderItems');
  }

  private extractOrderItems(
    success: Record<string, unknown>,
    stage: PendingUnitsStage
  ): Record<string, unknown>[] {
    const root = success as {
      Body?: {
        OrderItems?: { OrderItem?: unknown };
        Orders?: { Order?: unknown };
      };
    };

    const directNode = root?.Body?.OrderItems?.OrderItem;
    if (directNode !== null && directNode !== undefined) {
      return toArray(directNode) as Record<string, unknown>[];
    }

    const ordersNode = root?.Body?.Orders?.Order;
    if (ordersNode !== null && ordersNode !== undefined) {
      const collected: Record<string, unknown>[] = [];
      for (const order of toArray(ordersNode)) {
        const orderNode = order as Record<string, unknown>;
        const nestedNode = (orderNode.OrderItems as { OrderItem?: unknown } | undefined)
          ?.OrderItem;
        if (nestedNode === null || nestedNode === undefined) {
          continue;
        }
        for (const item of toArray(nestedNode)) {
          const itemNode = item as Record<string, unknown>;
          collected.push({
            ...itemNode,
            OrderId: itemNode.OrderId ?? orderNode.OrderId
          });
        }
      }
      if (collected.length > 0) {
        return collected;
      }
    }

    throw new SellerCenterPendingUnitsError(
      `No OrderItems data in Seller Center ${stage} response`,
      'upstream_error',
      stage
    );
  }

  private parseResponseBody(body: string, stage: PendingUnitsStage): ParsedResponseRoot {
    const trimmed = body.trim();
    if (trimmed.length === 0) {
      throw new SellerCenterPendingUnitsError(
        'Empty response from Seller Center',
        'upstream_error',
        stage
      );
    }

    const looksJson = trimmed.startsWith('{') || trimmed.startsWith('[');
    const parseXml = (): ParsedResponseRoot | null => {
      try {
        return this.xmlParser.parse(trimmed) as ParsedResponseRoot;
      } catch {
        return null;
      }
    };
    const parseJson = (): ParsedResponseRoot | null => {
      try {
        return JSON.parse(trimmed) as ParsedResponseRoot;
      } catch {
        return null;
      }
    };
    const hasKnownRoot = (value: ParsedResponseRoot | null): value is ParsedResponseRoot => {
      if (!value || typeof value !== 'object') {
        return false;
      }
      return 'SuccessResponse' in value || 'ErrorResponse' in value;
    };

    const primary = looksJson ? parseJson() : parseXml();
    if (hasKnownRoot(primary)) {
      return primary;
    }

    const fallback = looksJson ? parseXml() : parseJson();
    if (hasKnownRoot(fallback)) {
      return fallback;
    }

    throw new SellerCenterPendingUnitsError(
      `Failed to parse Seller Center ${stage} response`,
      'upstream_error',
      stage
    );
  }

  private requireSuccessResponse(
    parsed: ParsedResponseRoot,
    stage: PendingUnitsStage
  ): Record<string, unknown> {
    const parsedError = parseErrorResponse(parsed);
    if (parsedError) {
      throw new SellerCenterPendingUnitsError(
        parsedError.errorMessage ?? `Seller Center ${stage} returned ErrorResponse`,
        'upstream_error',
        stage
      );
    }

    const success = parsed.SuccessResponse;
    if (!success || typeof success !== 'object') {
      throw new SellerCenterPendingUnitsError(
        `Invalid Seller Center ${stage} response`,
        'upstream_error',
        stage
      );
    }

    return success as Record<string, unknown>;
  }
}
