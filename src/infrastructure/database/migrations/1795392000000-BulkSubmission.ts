import { MigrationInterface, QueryRunner } from "typeorm";

export class BulkSubmission1795392000000 implements MigrationInterface {
  async up(q: QueryRunner): Promise<void> {
    await q.query(`CREATE TABLE bulk_jobs (
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      workspace_id bigint NOT NULL REFERENCES workspaces(id),
      destination_stage_id bigint NOT NULL,
      filters jsonb NOT NULL,
      status varchar(32) NOT NULL CHECK (status IN ('queued','running','completed','completed_with_errors','failed')),
      total_items integer NOT NULL DEFAULT 0 CHECK (total_items BETWEEN 0 AND 50000),
      created_at timestamptz NOT NULL DEFAULT now(), started_at timestamptz, completed_at timestamptz,
      last_heartbeat_at timestamptz, last_error text,
      UNIQUE (workspace_id,id),
      FOREIGN KEY (workspace_id,destination_stage_id) REFERENCES stages(workspace_id,id)
    )`);
    await q.query(
      `CREATE INDEX bulk_jobs_queued_idx ON bulk_jobs (created_at,id) WHERE status = 'queued'`,
    );
    await q.query(`CREATE TABLE bulk_job_items (
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      workspace_id bigint NOT NULL, job_id bigint NOT NULL, opportunity_id bigint NOT NULL,
      expected_version bigint NOT NULL CHECK (expected_version > 0),
      status varchar(24) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','applied','skipped_conflict','skipped_noop','failed')),
      attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0), last_error text, processed_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (job_id,opportunity_id), UNIQUE (workspace_id,id),
      FOREIGN KEY (workspace_id,job_id) REFERENCES bulk_jobs(workspace_id,id),
      FOREIGN KEY (workspace_id,opportunity_id) REFERENCES opportunities(workspace_id,id)
    )`);
    await q.query(
      `CREATE INDEX bulk_job_items_pending_idx ON bulk_job_items (job_id,id) WHERE status = 'pending'`,
    );
    await q.query(`CREATE TABLE idempotency_keys (
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      workspace_id bigint NOT NULL, key varchar(200) NOT NULL, request_hash char(64) NOT NULL,
      job_id bigint NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (workspace_id,key), FOREIGN KEY (workspace_id,job_id) REFERENCES bulk_jobs(workspace_id,id)
    )`);
    await q.query(`CREATE TABLE outbox_events (
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      workspace_id bigint NOT NULL, job_id bigint NOT NULL, event_type varchar(50) NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(), published_at timestamptz,
      attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0), next_attempt_at timestamptz NOT NULL DEFAULT now(),
      FOREIGN KEY (workspace_id,job_id) REFERENCES bulk_jobs(workspace_id,id)
    )`);
    await q.query(
      `CREATE INDEX outbox_unpublished_idx ON outbox_events (next_attempt_at,id) WHERE published_at IS NULL`,
    );
  }
  async down(q: QueryRunner): Promise<void> {
    await q.query("DROP TABLE outbox_events");
    await q.query("DROP TABLE idempotency_keys");
    await q.query("DROP TABLE bulk_job_items");
    await q.query("DROP TABLE bulk_jobs");
  }
}
