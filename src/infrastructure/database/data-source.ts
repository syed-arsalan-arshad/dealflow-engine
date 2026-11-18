import "reflect-metadata";
import "dotenv/config";
import { DataSource, DataSourceOptions } from "typeorm";
import { validateEnvironment } from "../../config/environment";
import { databaseOptions } from "./database.options";
import { join } from "node:path";

const env = validateEnvironment(process.env);
const options = databaseOptions(env, "api");
export const dataSource = new DataSource({
  ...options,
  migrations: [join(__dirname, "migrations", "*.{js,ts}")],
} as DataSourceOptions);
