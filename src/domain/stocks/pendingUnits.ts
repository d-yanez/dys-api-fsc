export interface PendingUnitItem {
  orderId: string;
  orderItemId: string;
  quantity: number;
}

export interface PendingUnitsSnapshot {
  sellerSku: string;
  pendingUnits: number;
  items: PendingUnitItem[];
  scannedOrders: number;
}

export interface PendingUnitsRepository {
  getPendingUnitsBySku(sku: string): Promise<PendingUnitsSnapshot>;
}

export interface PendingUnitsAllSnapshot {
  units: Record<string, number>;
  scannedOrders: number;
}

export interface AllPendingUnitsRepository {
  getAllPendingUnits(): Promise<PendingUnitsAllSnapshot>;
}
