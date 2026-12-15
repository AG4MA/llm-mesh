import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

// Writes a consistent copy of a live SQLite database with VACUUM INTO, which is safe while the
// gateway keeps running. The copy contains transcripts and questions in clear text: store it with
// the same care as the database itself.
export function backupDatabase(sourcePath, destinationPath) {
  if (!sourcePath || sourcePath === ":memory:") throw new Error("A database file is required for a backup");
  if (!fs.existsSync(sourcePath)) throw new Error(`Database not found: ${sourcePath}`);
  const destination = path.resolve(destinationPath);
  if (fs.existsSync(destination)) throw new Error(`Backup already exists: ${destination}`);
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  const database = new DatabaseSync(sourcePath);
  try {
    database.exec("PRAGMA busy_timeout = 5000");
    database.exec(`VACUUM INTO '${destination.replaceAll("'", "''")}'`);
  } finally {
    database.close();
  }
  fs.chmodSync(destination, 0o600);
  return { path: destination, bytes: fs.statSync(destination).size };
}

export function defaultBackupPath(databasePath, date = new Date()) {
  const stamp = date.toISOString().replace(/[:.]/g, "-");
  return path.join(path.dirname(path.resolve(databasePath)), "backups", `mesh-${stamp}.db`);
}
