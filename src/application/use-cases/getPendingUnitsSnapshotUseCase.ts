import { AllPendingUnitsRepository } from '../../domain/stocks/pendingUnits';
import { PendingUnitsSnapshotDto } from '../dtos/pendingUnitsSnapshotDto';

export interface PendingUnitsSnapshotLogEvent {
  cacheHit: boolean;
  snapshotAgeMs: number;
  scannedOrders: number;
  skusWithPendingUnits: number;
  totalPendingUnits: number;
  elapsedMs: number;
}

export interface GetPendingUnitsSnapshotUseCaseOptions {
  now?: () => number;
  log?: (event: PendingUnitsSnapshotLogEvent) => void;
}

interface CachedSnapshot {
  dto: PendingUnitsSnapshotDto;
  readAtMs: number;
}

const MAX_MAX_AGE_SECONDS = 300;

function countUnits(units: Record<string, number>): { skus: number; total: number } {
  const entries = Object.values(units);
  return {
    skus: entries.length,
    total: entries.reduce((sum, value) => sum + value, 0)
  };
}

export class GetPendingUnitsSnapshotUseCase {
  private readonly now: () => number;
  private readonly log?: (event: PendingUnitsSnapshotLogEvent) => void;
  private cache: CachedSnapshot | null = null;
  private inFlight: Promise<CachedSnapshot> | null = null;

  constructor(
    private readonly repository: AllPendingUnitsRepository,
    options?: GetPendingUnitsSnapshotUseCaseOptions
  ) {
    this.now = options?.now ?? (() => Date.now());
    this.log = options?.log;
  }

  async execute(maxAgeSeconds: number): Promise<PendingUnitsSnapshotDto> {
    if (!Number.isInteger(maxAgeSeconds) || maxAgeSeconds < 0 || maxAgeSeconds > MAX_MAX_AGE_SECONDS) {
      throw new Error('Invalid maxAgeSeconds');
    }

    const startedAt = this.now();
    const cached = this.cache;

    if (cached) {
      const ageMs = startedAt - cached.readAtMs;
      if (ageMs <= maxAgeSeconds * 1000) {
        this.emitLog(true, ageMs, cached.dto, startedAt);
        return this.toDto(cached);
      }
    }

    if (this.inFlight) {
      const snapshot = await this.inFlight;
      this.emitLog(false, this.now() - snapshot.readAtMs, snapshot.dto, startedAt);
      return this.toDto(snapshot);
    }

    const scanPromise = this.runScan();
    this.inFlight = scanPromise;

    try {
      const snapshot = await scanPromise;
      this.emitLog(false, this.now() - snapshot.readAtMs, snapshot.dto, startedAt);
      return this.toDto(snapshot);
    } finally {
      if (this.inFlight === scanPromise) {
        this.inFlight = null;
      }
    }
  }

  private async runScan(): Promise<CachedSnapshot> {
    const result = await this.repository.getAllPendingUnits();
    const readAtMs = this.now();
    const unitsBySku = new Map<string, number>();
    const units: Record<string, number> = {};

    for (const [sellerSku, quantity] of Object.entries(result.units)) {
      if (Number.isInteger(quantity) && quantity > 0) {
        unitsBySku.set(sellerSku, quantity);
      }
    }
    for (const [sellerSku, quantity] of unitsBySku) {
      Object.defineProperty(units, sellerSku, {
        value: quantity,
        enumerable: true,
        configurable: true,
        writable: true
      });
    }

    const snapshot: CachedSnapshot = {
      dto: {
        success: true,
        complete: true,
        readAt: new Date(readAtMs).toISOString(),
        scannedOrders: result.scannedOrders,
        units
      },
      readAtMs
    };

    this.cache = snapshot;
    return snapshot;
  }

  private toDto(snapshot: CachedSnapshot): PendingUnitsSnapshotDto {
    return {
      success: snapshot.dto.success,
      complete: snapshot.dto.complete,
      readAt: snapshot.dto.readAt,
      scannedOrders: snapshot.dto.scannedOrders,
      units: { ...snapshot.dto.units }
    };
  }

  private emitLog(
    cacheHit: boolean,
    snapshotAgeMs: number,
    dto: PendingUnitsSnapshotDto,
    startedAt: number
  ): void {
    if (!this.log) {
      return;
    }
    const counts = countUnits(dto.units);
    this.log({
      cacheHit,
      snapshotAgeMs: Math.max(0, snapshotAgeMs),
      scannedOrders: dto.scannedOrders,
      skusWithPendingUnits: counts.skus,
      totalPendingUnits: counts.total,
      elapsedMs: this.now() - startedAt
    });
  }
}
