import { MigrationInterface, QueryRunner } from "typeorm";
export class BulkTransitions1795478400000 implements MigrationInterface {
  async up(q: QueryRunner): Promise<void> {
    await q.query(
      "ALTER TABLE opportunity_transitions ADD COLUMN bulk_job_item_id bigint",
    );
    await q.query(
      "ALTER TABLE opportunity_transitions ADD CONSTRAINT transitions_bulk_item_fk FOREIGN KEY (workspace_id, bulk_job_item_id) REFERENCES bulk_job_items(workspace_id,id)",
    );
    await q.query(
      "CREATE UNIQUE INDEX transitions_bulk_item_unique ON opportunity_transitions (bulk_job_item_id) WHERE bulk_job_item_id IS NOT NULL",
    );
  }
  async down(q: QueryRunner): Promise<void> {
    await q.query("DROP INDEX transitions_bulk_item_unique");
    await q.query(
      "ALTER TABLE opportunity_transitions DROP CONSTRAINT transitions_bulk_item_fk",
    );
    await q.query(
      "ALTER TABLE opportunity_transitions DROP COLUMN bulk_job_item_id",
    );
  }
}
