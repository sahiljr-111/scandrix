import { stat } from 'node:fs/promises';
import path from 'node:path';

const CANDIDATES = [
  '.sequelizerc',
  '.sequelizerc.js',
  'config/database.js',
  'config/database.ts',
  'config/database.json',
  'config/config.js',
  'config/config.json',
  'config/sequelize.js',
  'config/sequelize.ts',
  'src/config/database.js',
  'src/config/database.ts',
  'src/config/sequelize.ts',
  'src/database/index.ts',
  'src/database/index.js',
  'src/db/index.ts',
  'src/db/index.js',
];

export async function findDbConfigFiles(serviceDir: string): Promise<string[]> {
  const found: string[] = [];
  for (const candidate of CANDIDATES) {
    const full = path.join(serviceDir, candidate);
    if (await isFile(full)) found.push(full);
  }
  return found;
}

async function isFile(p: string): Promise<boolean> {
  try {
    const s = await stat(p);
    return s.isFile();
  } catch {
    return false;
  }
}
