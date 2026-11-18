import { dataSource } from "./data-source";

async function migrate(): Promise<void> {
  await dataSource.initialize();
  try {
    const migrations = await dataSource.runMigrations({ transaction: "each" });
    console.log(
      JSON.stringify({
        event: "migrations_complete",
        applied: migrations.length,
      }),
    );
  } finally {
    await dataSource.destroy();
  }
}

migrate().catch((error: unknown) => {
  console.error(
    JSON.stringify({ event: "migration_failed", error: String(error) }),
  );
  process.exitCode = 1;
});
