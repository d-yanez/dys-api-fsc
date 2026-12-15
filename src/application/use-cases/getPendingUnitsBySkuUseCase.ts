import { PendingUnitsRepository } from '../../domain/stocks/pendingUnits';
import { PendingUnitsDto } from '../dtos/pendingUnitsDto';

export class GetPendingUnitsBySkuUseCase {
  constructor(private readonly pendingUnitsRepository: PendingUnitsRepository) {}

  async execute(sku: string): Promise<PendingUnitsDto> {
    if (!sku || !/^\d+$/.test(sku)) {
      throw new Error('Invalid sku');
    }

    const snapshot = await this.pendingUnitsRepository.getPendingUnitsBySku(sku);

    return {
      success: true,
      sellerSku: snapshot.sellerSku,
      pendingUnits: snapshot.pendingUnits,
      items: snapshot.items,
      scannedOrders: snapshot.scannedOrders,
      complete: true,
      readAt: new Date().toISOString()
    };
  }
}
