import { StockUpdateRepository } from '../../domain/stocks/stockUpdateRepository';
import { env } from '../../infrastructure/config/env';
import { UpdateStockRequestDto, UpdateStockResponseDto } from '../dtos/updateStockDto';

export const FACILITY_MISMATCH_MESSAGE = 'facilityId no coincide con SC_GSC_FACILITY_ID';

export class FacilityMismatchError extends Error {
  constructor() {
    super(FACILITY_MISMATCH_MESSAGE);
    this.name = 'FacilityMismatchError';
  }
}

export function assertFacilityIdMatches(present: boolean, facilityId: unknown): void {
  if (!present) {
    return;
  }
  if (typeof facilityId !== 'string' || facilityId !== env.scGscFacilityId) {
    throw new FacilityMismatchError();
  }
}

export class UpdateStockUseCase {
  constructor(private readonly stockUpdateRepository: StockUpdateRepository) {}

  async execute(input: UpdateStockRequestDto): Promise<UpdateStockResponseDto> {
    const sellerSku = String(input.sellerSku ?? '').trim();
    const quantity = input.quantity;

    if (!sellerSku || !/^\d+$/.test(sellerSku)) {
      throw new Error('Invalid sellerSku');
    }

    if (!Number.isInteger(quantity) || quantity < 0) {
      throw new Error('Invalid quantity');
    }

    assertFacilityIdMatches(
      Object.prototype.hasOwnProperty.call(input, 'facilityId'),
      input.facilityId
    );

    return this.stockUpdateRepository.updateStock({
      sellerSku,
      quantity
    });
  }
}
