import { MigrationInterface, QueryRunner } from "typeorm";

/** TypeORM creates its ledger using SERIAL; make its key match the project convention. */
export class MigrationLedgerIdentity1795305600000 implements MigrationInterface {
  async up(q: QueryRunner): Promise<void> {
    const rows: { sequence_name: string | null }[] = await q.query(
      "SELECT pg_get_serial_sequence('migrations', 'id') AS sequence_name",
    );
    const oldSequence = rows[0].sequence_name;
    await q.query("ALTER TABLE migrations ALTER COLUMN id DROP DEFAULT");
    await q.query("ALTER TABLE migrations ALTER COLUMN id TYPE bigint");
    if (oldSequence) {
      // The name comes from PostgreSQL, not client input; quote it as a regclass server-side.
      const statements: { sql: string }[] = await q.query(
        "SELECT format('DROP SEQUENCE %s', $1::regclass) AS sql",
        [oldSequence],
      );
      await q.query(statements[0].sql);
    }
    await q.query(
      "ALTER TABLE migrations ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY",
    );
    await q.query(
      "SELECT setval(pg_get_serial_sequence('migrations','id'), COALESCE(MAX(id),1), COUNT(*) > 0) FROM migrations",
    );
  }
  async down(): Promise<void> {
    throw new Error(
      "Migration ledger identity conversion is not automatically reversible",
    );
  }
}
