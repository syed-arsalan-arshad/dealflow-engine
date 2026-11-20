import { MigrationInterface, QueryRunner } from "typeorm";
export class BulkRecovery1795564800000 implements MigrationInterface {
  async up(q: QueryRunner): Promise<void> {
    await q.query(
      `ALTER TABLE bulk_jobs ADD COLUMN lease_owner text, ADD COLUMN lease_generation bigint NOT NULL DEFAULT 0, ADD COLUMN lease_expires_at timestamptz, ADD COLUMN next_recovery_at timestamptz NOT NULL DEFAULT (now() + interval '30 seconds')`,
    );
    await q.query(
      `CREATE INDEX bulk_jobs_recovery_idx ON bulk_jobs (next_recovery_at,id) WHERE status IN ('queued','running')`,
    );
    await q.query(
      "CREATE INDEX outbox_unpublished_job_idx ON outbox_events (workspace_id,job_id) WHERE published_at IS NULL",
    );
  }
  async down(q: QueryRunner): Promise<void> {
    await q.query("DROP INDEX outbox_unpublished_job_idx");
    await q.query("DROP INDEX bulk_jobs_recovery_idx");
    await q.query(
      "ALTER TABLE bulk_jobs DROP COLUMN next_recovery_at, DROP COLUMN lease_expires_at, DROP COLUMN lease_generation, DROP COLUMN lease_owner",
    );
  }
}
