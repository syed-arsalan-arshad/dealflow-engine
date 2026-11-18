import { MigrationInterface, QueryRunner } from "typeorm";

/** Establishes the migration baseline without creating business tables. */
export class Foundation1795046400000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query("SELECT 1");
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query("SELECT 1");
  }
}
