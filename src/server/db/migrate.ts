#!/usr/bin/env bun
import { config } from "dotenv";
config({ path: ".env.local" });

import { neon } from "@neondatabase/serverless";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is not set");
  process.exit(1);
}

const sql = neon(url);

// Ensure the drizzle migrations tracking table exists
await sql.query(`
  CREATE TABLE IF NOT EXISTS "__drizzle_migrations" (
    id serial PRIMARY KEY,
    hash text NOT NULL,
    created_at bigint
  )
`);

const migrationsDir = "./src/server/db/migrations";
const files = (await readdir(migrationsDir))
  .filter((f) => f.endsWith(".sql"))
  .sort();

for (const file of files) {
  const hash = file;

  // Check if already applied
  const rows = await sql.query(
    `SELECT id FROM "__drizzle_migrations" WHERE hash = $1 LIMIT 1`,
    [hash],
  );
  if (rows.length > 0) {
    console.log(`  skipped (already applied): ${file}`);
    continue;
  }

  const content = await readFile(join(migrationsDir, file), "utf8");

  // Strip single-line comments, split on statement-breakpoint markers, then on semicolons
  const stripped = content
    .replace(/--[^\n]*/g, "") // remove -- comments
    .replace(/-->\s*statement-breakpoint/gi, ";"); // treat breakpoint markers as semicolons

  const statements = stripped
    .split(";")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  for (const stmt of statements) {
    const clean = stmt.trim();
    if (!clean) continue;
    try {
      await sql.query(clean);
    } catch (err) {
      // Ignore "already exists" errors for idempotent DDL
      const msg = String(err);
      if (
        msg.includes("already exists") ||
        (msg.includes("does not exist") && clean.toLowerCase().includes("drop"))
      ) {
        // safe to skip
      } else {
        console.error(`  ERROR in ${file}:\n  ${clean.slice(0, 120)}`);
        throw err;
      }
    }
  }

  // Record migration as applied
  await sql.query(
    `INSERT INTO "__drizzle_migrations" (hash, created_at) VALUES ($1, $2)`,
    [hash, Date.now()],
  );
  console.log(`  applied: ${file}`);
}

console.log("Migrations applied.");
process.exit(0);
