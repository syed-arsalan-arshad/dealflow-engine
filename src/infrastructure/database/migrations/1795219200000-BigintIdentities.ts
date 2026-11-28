import { MigrationInterface, QueryRunner } from "typeorm";

/** Upgrade the previous UUID schema without discarding its rows or relationships. */
export class BigintIdentities1795219200000 implements MigrationInterface {
  async up(q: QueryRunner): Promise<void> {
    await q.query(
      "LOCK TABLE workspaces, stages, opportunities, opportunity_transitions IN ACCESS EXCLUSIVE MODE",
    );
    for (const table of [
      "workspaces",
      "stages",
      "opportunities",
      "opportunity_transitions",
    ]) {
      await q.query(
        `CREATE TEMP TABLE ${table}_id_map (old_id uuid PRIMARY KEY, new_id bigint GENERATED ALWAYS AS IDENTITY) ON COMMIT DROP`,
      );
      await q.query(
        `INSERT INTO ${table}_id_map (old_id) SELECT id FROM ${table} ORDER BY id`,
      );
    }
    await q.query(
      `CREATE TABLE workspaces_new (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, name varchar(200) NOT NULL, created_at timestamptz NOT NULL DEFAULT now())`,
    );
    await q.query(
      `CREATE TABLE stages_new (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, workspace_id bigint NOT NULL REFERENCES workspaces_new(id), name varchar(200) NOT NULL, position integer NOT NULL CHECK (position >= 0), UNIQUE(workspace_id,id), UNIQUE(workspace_id,position))`,
    );
    await q.query(
      `CREATE TABLE opportunities_new (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, workspace_id bigint NOT NULL REFERENCES workspaces_new(id), stage_id bigint NOT NULL, name varchar(200) NOT NULL, owner_id varchar(200) NOT NULL, status varchar(20) NOT NULL CHECK(status IN ('open','won','lost','abandoned')), value_minor bigint NOT NULL CHECK(value_minor >= 0 AND value_minor <= 9007199254740991), version bigint NOT NULL DEFAULT 1 CHECK(version > 0), created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), UNIQUE(workspace_id,id), FOREIGN KEY(workspace_id,stage_id) REFERENCES stages_new(workspace_id,id))`,
    );
    await q.query(
      `CREATE TABLE opportunity_transitions_new (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, workspace_id bigint NOT NULL, opportunity_id bigint NOT NULL, from_stage_id bigint NOT NULL, to_stage_id bigint NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), FOREIGN KEY(workspace_id,opportunity_id) REFERENCES opportunities_new(workspace_id,id), FOREIGN KEY(workspace_id,from_stage_id) REFERENCES stages_new(workspace_id,id), FOREIGN KEY(workspace_id,to_stage_id) REFERENCES stages_new(workspace_id,id), CHECK(from_stage_id <> to_stage_id))`,
    );
    await q.query(
      `INSERT INTO workspaces_new (id,name,created_at) OVERRIDING SYSTEM VALUE SELECT m.new_id,w.name,w.created_at FROM workspaces w JOIN workspaces_id_map m ON m.old_id=w.id`,
    );
    await q.query(
      `INSERT INTO stages_new (id,workspace_id,name,position) OVERRIDING SYSTEM VALUE SELECT m.new_id,wm.new_id,s.name,s.position FROM stages s JOIN stages_id_map m ON m.old_id=s.id JOIN workspaces_id_map wm ON wm.old_id=s.workspace_id`,
    );
    await q.query(
      `INSERT INTO opportunities_new (id,workspace_id,stage_id,name,owner_id,status,value_minor,version,created_at,updated_at) OVERRIDING SYSTEM VALUE SELECT m.new_id,wm.new_id,sm.new_id,o.name,o.owner_id,o.status,o.value_minor,o.version,o.created_at,o.updated_at FROM opportunities o JOIN opportunities_id_map m ON m.old_id=o.id JOIN workspaces_id_map wm ON wm.old_id=o.workspace_id JOIN stages_id_map sm ON sm.old_id=o.stage_id`,
    );
    await q.query(
      `INSERT INTO opportunity_transitions_new (id,workspace_id,opportunity_id,from_stage_id,to_stage_id,created_at) OVERRIDING SYSTEM VALUE SELECT m.new_id,wm.new_id,om.new_id,fm.new_id,tm.new_id,t.created_at FROM opportunity_transitions t JOIN opportunity_transitions_id_map m ON m.old_id=t.id JOIN workspaces_id_map wm ON wm.old_id=t.workspace_id JOIN opportunities_id_map om ON om.old_id=t.opportunity_id JOIN stages_id_map fm ON fm.old_id=t.from_stage_id JOIN stages_id_map tm ON tm.old_id=t.to_stage_id`,
    );
    for (const table of [
      "workspaces_new",
      "stages_new",
      "opportunities_new",
      "opportunity_transitions_new",
    ]) {
      await q.query(
        `SELECT setval(pg_get_serial_sequence('${table}', 'id'), COALESCE(MAX(id), 1), COUNT(*) > 0) FROM ${table}`,
      );
    }
    await q.query("DROP TABLE opportunity_transitions");
    await q.query("DROP TABLE opportunities");
    await q.query("DROP TABLE stages");
    await q.query("DROP TABLE workspaces");
    for (const table of [
      "workspaces",
      "stages",
      "opportunities",
      "opportunity_transitions",
    ])
      await q.query(`ALTER TABLE ${table}_new RENAME TO ${table}`);
    await q.query(
      "CREATE INDEX opportunities_workspace_stage_id_idx ON opportunities (workspace_id, stage_id, id)",
    );
    await q.query(
      "CREATE INDEX transitions_opportunity_idx ON opportunity_transitions (workspace_id, opportunity_id, created_at, id)",
    );
  }
  async down(): Promise<void> {
    throw new Error(
      "BIGINT ID migration cannot be reversed without the original UUID mapping; restore a backup instead",
    );
  }
}
