import { stat } from 'node:fs/promises';
import path from 'node:path';

const CANDIDATES = [
  'migrations',
  'src/migrations',
  'db/migrations',
  'database/migrations',
  'sequelize/migrations',
  'src/db/migrations',
  'src/database/migrations',
];

export async function findMigrationsDir(serviceDir: string): Promise<string | null> {
  for (const candidate of CANDIDATES) {
    const full = path.join(serviceDir, candidate);
    if (await isDirectory(full)) return full;
  }
  return null;
}

async function isDirectory(p: string): Promise<boolean> {
  try {
    const s = await stat(p);
    return s.isDirectory();
  } catch {
    return false;
  }
}
