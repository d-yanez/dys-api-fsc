import {
  AllPendingUnitsRepository,
  PendingUnitItem,
  PendingUnitsAllSnapshot,
  PendingUnitsRepository,
  PendingUnitsSnapshot
} from '../../domain/stocks/pendingUnits';
import {
  PendingOrdersScanner,
  SellerCenterPendingUnitsError,
  isSellerCenterTimeoutError,
  parsePendingItemQuantity,
  toTrimmedStringOrNull,
  type PendingOrderScanResult,
  type PendingUnitsErrorCode,
  type PendingUnitsStage
} from './pendingUnitsScanner';
import { logger } from '../logger/logger';

export { SellerCenterPendingUnitsError };
export type { PendingUnitsErrorCode, PendingUnitsStage };

export interface PendingUnitsRepositorySellerCenterOptions {
  pageSize?: number;
  maxPages?: number;
  itemBatchSize?: number;
}

interface PendingAllSkuItem extends PendingUnitItem {
  sellerSku: string;
}

function setOwnUnit(units: Record<string, number>, sellerSku: string, quantity: number): void {
  Object.defineProperty(units, sellerSku, {
    value: quantity,
    enumerable: true,
    configurable: true,
    writable: true
  });
}

export class PendingUnitsRepositorySellerCenter
  implements PendingUnitsRepository, AllPendingUnitsRepository
{
  private readonly scanner: PendingOrdersScanner;

  constructor(options?: PendingUnitsRepositorySellerCenterOptions) {
    this.scanner = new PendingOrdersScanner(options);
  }

  async getPendingUnitsBySku(sku: string): Promise<PendingUnitsSnapshot> {
    const startedAt = Date.now();
    let pages = 0;
    let scannedOrders = 0;

    try {
      const scan = await this.scanner.scanPendingOrders();
      pages = scan.pages;
      scannedOrders = scan.scannedOrders;

      const items = this.resolvePendingItems(sku, scan.rawItems);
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

  async getAllPendingUnits(): Promise<PendingUnitsAllSnapshot> {
    const startedAt = Date.now();

    try {
      const scan = await this.scanner.scanPendingOrders();
      const items = this.resolveAllPendingItems(scan.rawItems);
      const unitsBySku = new Map<string, number>();
      const units: Record<string, number> = {};
      let totalPendingUnits = 0;

      for (const item of items) {
        unitsBySku.set(item.sellerSku, (unitsBySku.get(item.sellerSku) ?? 0) + item.quantity);
        totalPendingUnits += item.quantity;
      }
      for (const [sellerSku, quantity] of unitsBySku) {
        setOwnUnit(units, sellerSku, quantity);
      }

      const elapsedMs = Date.now() - startedAt;
      logger.info(
        {
          outcome: 'complete',
          scope: 'all',
          scannedOrders: scan.scannedOrders,
          skusWithPendingUnits: unitsBySku.size,
          totalPendingUnits,
          pages: scan.pages,
          elapsedMs
        },
        '✅ Pending units full scan complete'
      );

      return {
        units,
        scannedOrders: scan.scannedOrders
      };
    } catch (err: unknown) {
      logger.error(
        {
          outcome: 'error',
          scope: 'all',
          elapsedMs: Date.now() - startedAt,
          errorType: err instanceof Error ? err.name : typeof err,
          errorCode:
            err instanceof SellerCenterPendingUnitsError
              ? err.code
              : isSellerCenterTimeoutError(err)
                ? 'upstream_timeout'
                : 'unexpected'
        },
        '❌ Pending units full scan failed'
      );
      throw err;
    }
  }

  private resolvePendingItems(
    sku: string,
    rawItems: PendingOrderScanResult['rawItems']
  ): PendingUnitItem[] {
    if (rawItems.length === 0) {
      return [];
    }

    const itemsById = new Map<string, PendingUnitItem>();

    for (const rawItem of rawItems) {
      const item = rawItem.item;
      const sellerSku = toTrimmedStringOrNull(item.Sku);

      if (sellerSku === null) {
        throw new SellerCenterPendingUnitsError(
          'Pending item is missing Sku',
          'invalid_item',
          'map'
        );
      }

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

  private resolveAllPendingItems(
    rawItems: PendingOrderScanResult['rawItems']
  ): PendingAllSkuItem[] {
    if (rawItems.length === 0) {
      return [];
    }

    const itemsById = new Map<string, PendingAllSkuItem>();

    for (const rawItem of rawItems) {
      const item = rawItem.item;
      const sellerSku = toTrimmedStringOrNull(item.Sku);

      if (sellerSku === null) {
        throw new SellerCenterPendingUnitsError(
          'Pending item is missing Sku',
          'invalid_item',
          'map'
        );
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
        sellerSku,
        orderId,
        orderItemId,
        quantity
      });
    }

    return [...itemsById.values()];
  }
}
