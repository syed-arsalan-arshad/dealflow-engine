import { MigrationInterface, QueryRunner } from "typeorm";
/** One database policy is shared by all worker replicas. */
export class BulkIsolation1795651200000 implements MigrationInterface {
  async up(q: QueryRunner): Promise<void> {
    await q.query(
      `CREATE TABLE bulk_concurrency_policy (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, singleton boolean NOT NULL DEFAULT true UNIQUE CHECK (singleton), max_active integer NOT NULL CHECK (max_active BETWEEN 1 AND 20))`,
    );
    await q.query(
      `INSERT INTO bulk_concurrency_policy (max_active) VALUES (2)`,
    );
    await q.query(
      "UPDATE bulk_jobs SET lease_owner=NULL, lease_expires_at=NULL, status=CASE WHEN status='running' THEN 'queued' ELSE status END WHERE lease_owner IS NOT NULL AND lease_expires_at<=clock_timestamp() AND status IN ('queued','running')",
    );
    await q.query(
      `CREATE UNIQUE INDEX bulk_one_active_per_workspace ON bulk_jobs (workspace_id) WHERE lease_owner IS NOT NULL`,
    );
  }
  async down(q: QueryRunner): Promise<void> {
    await q.query("DROP INDEX bulk_one_active_per_workspace");
    await q.query("DROP TABLE bulk_concurrency_policy");
  }
}
