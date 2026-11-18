import { MigrationInterface, QueryRunner } from "typeorm";

export class OpportunityFoundation1795132800000 implements MigrationInterface {
  async up(q: QueryRunner): Promise<void> {
    await q.query(
      `CREATE TABLE workspaces (id uuid PRIMARY KEY, name varchar(200) NOT NULL, created_at timestamptz NOT NULL DEFAULT now())`,
    );
    await q.query(
      `CREATE TABLE stages (id uuid PRIMARY KEY, workspace_id uuid NOT NULL REFERENCES workspaces(id), name varchar(200) NOT NULL, position integer NOT NULL CHECK (position >= 0), UNIQUE (workspace_id, id), UNIQUE (workspace_id, position))`,
    );
    await q.query(
      `CREATE TABLE opportunities (id uuid PRIMARY KEY, workspace_id uuid NOT NULL REFERENCES workspaces(id), stage_id uuid NOT NULL, name varchar(200) NOT NULL, owner_id varchar(200) NOT NULL, status varchar(20) NOT NULL CHECK (status IN ('open','won','lost','abandoned')), value_minor bigint NOT NULL CHECK (value_minor >= 0 AND value_minor <= 9007199254740991), version bigint NOT NULL DEFAULT 1 CHECK (version > 0), created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), UNIQUE (workspace_id, id), FOREIGN KEY (workspace_id, stage_id) REFERENCES stages(workspace_id, id))`,
    );
    await q.query(
      `CREATE INDEX opportunities_workspace_stage_id_idx ON opportunities (workspace_id, stage_id, id)`,
    );
    await q.query(
      `CREATE TABLE opportunity_transitions (id uuid PRIMARY KEY, workspace_id uuid NOT NULL, opportunity_id uuid NOT NULL, from_stage_id uuid NOT NULL, to_stage_id uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), FOREIGN KEY (workspace_id, opportunity_id) REFERENCES opportunities(workspace_id, id), FOREIGN KEY (workspace_id, from_stage_id) REFERENCES stages(workspace_id, id), FOREIGN KEY (workspace_id, to_stage_id) REFERENCES stages(workspace_id, id), CHECK (from_stage_id <> to_stage_id))`,
    );
    await q.query(
      `CREATE INDEX transitions_opportunity_idx ON opportunity_transitions (workspace_id, opportunity_id, created_at, id)`,
    );
  }
  async down(q: QueryRunner): Promise<void> {
    await q.query("DROP TABLE opportunity_transitions");
    await q.query("DROP TABLE opportunities");
    await q.query("DROP TABLE stages");
    await q.query("DROP TABLE workspaces");
  }
}
