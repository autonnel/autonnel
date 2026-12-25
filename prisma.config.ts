import 'dotenv/config'
import { defineConfig } from "prisma/config";
import { prismaSchemaPath } from "./scripts/plugin-config.mjs";

export default defineConfig({
  schema: prismaSchemaPath(process.cwd()),
  datasource: { 
    url: process.env.DATABASE_URL ?? "postgresql://dummy:dummy@localhost:5432/dummy",
  }
});