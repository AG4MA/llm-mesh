// Consistent copy of the live database: npm run backup [-- /path/to/copy.db]
import { backupDatabase, defaultBackupPath } from "../src/backup.js";
import { getConfig } from "../src/config.js";

try {
  const config = getConfig();
  const destination = process.argv[2] ?? defaultBackupPath(config.databasePath);
  const result = backupDatabase(config.databasePath, destination);
  console.log(`Backup written: ${result.path} (${result.bytes} bytes)`);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
