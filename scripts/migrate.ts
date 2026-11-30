import { join } from 'node:path';
import { loadConfig } from '../src/lib/config';
import {
  ensureDatabaseDirectory,
  migrate,
  openDatabase,
  readUserVersion,
} from '../src/lib/db';

// Astro loads .env for the web process; CLI scripts must do it themselves.
if (typeof process.loadEnvFile === 'function') {
  try {
    process.loadEnvFile();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

const config = loadConfig({ requireDatabase: false });
ensureDatabaseDirectory(config.databasePath);

const db = openDatabase(config.databasePath);
try {
  const result = migrate(db, join(process.cwd(), 'db/migrations'));
  console.log(
    JSON.stringify({
      event: 'db.migrate',
      database: config.databasePath,
      from: result.from,
      to: result.to,
      applied: result.applied,
      version: readUserVersion(db),
    }),
  );
} finally {
  db.close();
}
