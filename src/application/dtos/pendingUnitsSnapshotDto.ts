export interface PendingUnitsSnapshotDto {
  success: true;
  complete: true;
  readAt: string;
  scannedOrders: number;
  units: Record<string, number>;
}
