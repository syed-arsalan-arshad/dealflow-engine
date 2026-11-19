import { Injectable } from "@nestjs/common";
import { EntityManager } from "typeorm";
export interface OutboxRow {
  id: string;
  workspace_id: string;
  job_id: string;
  attempts: number;
}
@Injectable()
export class OutboxPublisherRepository {
  async lockDue(manager: EntityManager): Promise<OutboxRow | undefined> {
    const rows: OutboxRow[] = await manager.query(
      `SELECT id,workspace_id,job_id,attempts FROM outbox_events WHERE published_at IS NULL AND next_attempt_at<=now() ORDER BY id FOR UPDATE SKIP LOCKED LIMIT 1`,
    );
    return rows[0];
  }
  async published(id: string, manager: EntityManager): Promise<void> {
    await manager.query(
      "UPDATE outbox_events SET published_at=now(),attempts=attempts+1 WHERE id=$1 AND published_at IS NULL",
      [id],
    );
  }
  async retryLater(
    id: string,
    attempts: number,
    manager: EntityManager,
  ): Promise<void> {
    const delay = Math.min(60, 2 ** Math.min(attempts, 6));
    await manager.query(
      "UPDATE outbox_events SET attempts=attempts+1,next_attempt_at=now()+($2::integer * interval '1 second') WHERE id=$1 AND published_at IS NULL",
      [id, delay],
    );
  }
}
