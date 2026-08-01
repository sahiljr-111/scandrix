import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import fg from 'fast-glob';
import { detectSequelize, type SequelizeDetection } from './detectors/sequelize.detector.js';
import { findModelsDir } from './detectors/models.detector.js';
import { findMigrationsDir } from './detectors/migrations.detector.js';
import { findDbConfigFiles } from './detectors/db-config.detector.js';

export interface ScanRepositoryOptions {
  /** Absolute path to the repository root on disk. */
  rootDir: string;
  /**
   * Additional glob ignore patterns beyond the defaults
   * (node_modules, dist, build, .git, etc).
   */
  extraIgnore?: string[];
  /** Hard cap on package.json files inspected. Default 200. */
  maxServices?: number;
}

export interface DetectedService {
  /** Display name. Prefers package.json "name", falls back to dir name. */
  name: string;
  /** Path relative to rootDir. Empty string for repo-root services. */
  relativePath: string;
  /** Absolute path. Useful for downstream parsers. */
  absolutePath: string;
  packageJson: {
    name: string | null;
    version: string | null;
    nodeEngine: string | null;
  };
  sequelize: SequelizeDetection;
  modelsDirRelativePath: string | null;
  migrationsDirRelativePath: string | null;
  dbConfigRelativePaths: string[];
}

export interface RepoScanResult {
  rootDir: string;
  filesScanned: number;
  services: DetectedService[];
  /** Services skipped due to maxServices cap. */
  skipped: number;
  durationMs: number;
}

const DEFAULT_IGNORE = [
  '**/node_modules/**',
  '**/dist/**',
  '**/build/**',
  '**/.next/**',
  '**/.turbo/**',
  '**/coverage/**',
  '**/.git/**',
  '**/.cache/**',
  '**/out/**',
];

export async function scanRepository(options: ScanRepositoryOptions): Promise<RepoScanResult> {
  const startedAt = Date.now();
  const { rootDir, extraIgnore = [], maxServices = 200 } = options;

  await ensureDirectory(rootDir);

  const ignore = [...DEFAULT_IGNORE, ...extraIgnore];
  const pkgPaths = await fg('**/package.json', {
    cwd: rootDir,
    ignore,
    dot: false,
    onlyFiles: true,
    absolute: false,
    suppressErrors: true,
  });

  const sorted = pkgPaths.sort((a, b) => a.split('/').length - b.split('/').length);
  const limited = sorted.slice(0, maxServices);
  const skipped = sorted.length - limited.length;

  const services: DetectedService[] = [];
  for (const relPkgPath of limited) {
    const service = await inspectServiceCandidate(rootDir, relPkgPath);
    if (service) services.push(service);
  }

  return {
    rootDir,
    filesScanned: pkgPaths.length,
    services,
    skipped,
    durationMs: Date.now() - startedAt,
  };
}

async function inspectServiceCandidate(
  rootDir: string,
  relPkgPath: string,
): Promise<DetectedService | null> {
  const absPkgPath = path.join(rootDir, relPkgPath);
  const serviceDir = path.dirname(absPkgPath);
  const relativePath = path.relative(rootDir, serviceDir).replace(/\\/g, '/');

  let pkgRaw: string;
  try {
    pkgRaw = await readFile(absPkgPath, 'utf8');
  } catch {
    return null;
  }

  let pkg: Record<string, unknown>;
  try {
    pkg = JSON.parse(pkgRaw) as Record<string, unknown>;
  } catch {
    return null;
  }

  const sequelize = detectSequelize(pkg);
  const [modelsDir, migrationsDir, dbConfigs] = await Promise.all([
    findModelsDir(serviceDir),
    findMigrationsDir(serviceDir),
    findDbConfigFiles(serviceDir),
  ]);

  // A package.json without sequelize AND without any DB-shaped artifacts is
  // probably tooling/config. Skip to avoid polluting service lists.
  if (
    !sequelize.detected &&
    modelsDir === null &&
    migrationsDir === null &&
    dbConfigs.length === 0
  ) {
    return null;
  }

  const pkgName = typeof pkg.name === 'string' ? pkg.name : null;
  const pkgVersion = typeof pkg.version === 'string' ? pkg.version : null;
  const nodeEngine =
    pkg.engines && typeof pkg.engines === 'object' && pkg.engines !== null
      ? ((pkg.engines as Record<string, unknown>).node as string | undefined) ?? null
      : null;

  return {
    name: pkgName ?? path.basename(serviceDir),
    relativePath,
    absolutePath: serviceDir,
    packageJson: {
      name: pkgName,
      version: pkgVersion,
      nodeEngine,
    },
    sequelize,
    modelsDirRelativePath: modelsDir
      ? path.relative(rootDir, modelsDir).replace(/\\/g, '/')
      : null,
    migrationsDirRelativePath: migrationsDir
      ? path.relative(rootDir, migrationsDir).replace(/\\/g, '/')
      : null,
    dbConfigRelativePaths: dbConfigs.map((p) => path.relative(rootDir, p).replace(/\\/g, '/')),
  };
}

async function ensureDirectory(p: string): Promise<void> {
  const s = await stat(p);
  if (!s.isDirectory()) {
    throw new Error(`scanRepository: rootDir is not a directory: ${p}`);
  }
}
