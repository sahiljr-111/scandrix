import { stat } from 'node:fs/promises';
import path from 'node:path';

const CANDIDATES = [
  'models',
  'src/models',
  'app/models',
  'lib/models',
  'server/models',
  'database/models',
  'db/models',
  'src/database/models',
  'src/db/models',
  'src/infrastructure/models',
];

/** Returns absolute path to the first models directory found, or null. */
export async function findModelsDir(serviceDir: string): Promise<string | null> {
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
