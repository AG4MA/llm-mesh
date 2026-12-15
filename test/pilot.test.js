import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { backupDatabase, defaultBackupPath } from "../src/backup.js";
import { openDatabase } from "../src/database.js";
import { MeshRepository } from "../src/repository.js";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

test("the pilot rehearsal script runs every step against a real local gateway", () => {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith("LLM_MESH_")) delete env[key];
  const output = execFileSync(process.execPath, [path.join(ROOT, "scripts", "pilot-rehearsal.js")], { env, encoding: "utf8", timeout: 60_000 });
  assert.match(output, /PROVA COMPLETA OK: \d+ passi superati\./);
  assert.doesNotMatch(output, /^ERR /m);
});

test("a hot backup is a consistent, separate copy and never overwrites an existing file", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "llm-mesh-backup-"));
  try {
    const source = path.join(directory, "mesh.db");
    const database = openDatabase(source);
    const repository = new MeshRepository(database, { presenceTtlSeconds: 90 });
    repository.createUser("backup@example.com", "correct horse battery staple");

    const target = defaultBackupPath(source, new Date("2026-12-01T10:00:00Z"));
    assert.equal(path.basename(target), "mesh-2026-12-01T10-00-00-000Z.db");
    const result = backupDatabase(source, target);
    assert.ok(result.bytes > 0);
    repository.createUser("after@example.com", "correct horse battery staple");
    database.close();

    const copy = new DatabaseSync(result.path, { readOnly: true });
    try {
      assert.equal(copy.prepare("SELECT COUNT(*) AS n FROM users").get().n, 1);
    } finally {
      copy.close();
    }
    assert.throws(() => backupDatabase(source, target), /already exists/);
    assert.throws(() => backupDatabase(":memory:", path.join(directory, "x.db")), /database file is required/);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
