import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { DataSource } from "typeorm";
import { Environment } from "../../../config/environment";
import { BulkRecoveryRepository } from "../repositories/bulk-recovery.repository";
@Injectable()
export class BulkRecoveryService {
  constructor(
    private readonly db: DataSource,
    private readonly repo: BulkRecoveryRepository,
    private readonly config: ConfigService<Environment, true>,
  ) {}
  async scheduleOne(): Promise<boolean> {
    return this.db.transaction((manager) =>
      this.repo.scheduleOne(
        this.config.get("BULK_RECOVERY_INTERVAL_MS", { infer: true }),
        manager,
      ),
    );
  }
}
