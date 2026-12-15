export interface PendingUnitsItemDto {
  orderId: string;
  orderItemId: string;
  quantity: number;
}

export interface PendingUnitsDto {
  success: true;
  sellerSku: string;
  pendingUnits: number;
  items: PendingUnitsItemDto[];
  scannedOrders: number;
  complete: true;
  readAt: string;
}
