import semver from 'semver';

export interface SequelizeDetection {
  detected: boolean;
  /** "sequelize" or "sequelize-typescript" (decorator-based variant). */
  packageName: 'sequelize' | 'sequelize-typescript' | null;
  /** Declared range in package.json (e.g. "^6.32.0"). */
  declaredRange: string | null;
  /** Coerced minimum version from the declared range, if parseable. */
  minVersion: string | null;
}

/**
 * Detects Sequelize usage from a package.json's dependency tree.
 * Looks at dependencies, devDependencies, and peerDependencies in that order.
 *
 * Note: we deliberately do NOT inspect node_modules for the *installed* version —
 * cloned repos may not have node_modules. We use the declared range as a proxy.
 */
export function detectSequelize(pkg: Record<string, unknown>): SequelizeDetection {
  const buckets = [
    pkg.dependencies,
    pkg.devDependencies,
    pkg.peerDependencies,
  ] as Array<Record<string, string> | undefined>;

  for (const bucket of buckets) {
    if (!bucket || typeof bucket !== 'object') continue;
    if (typeof bucket['sequelize-typescript'] === 'string') {
      const range = bucket['sequelize-typescript'];
      return {
        detected: true,
        packageName: 'sequelize-typescript',
        declaredRange: range,
        minVersion: coerceMin(range),
      };
    }
    if (typeof bucket.sequelize === 'string') {
      const range = bucket.sequelize;
      return {
        detected: true,
        packageName: 'sequelize',
        declaredRange: range,
        minVersion: coerceMin(range),
      };
    }
  }

  return {
    detected: false,
    packageName: null,
    declaredRange: null,
    minVersion: null,
  };
}

function coerceMin(range: string): string | null {
  const coerced = semver.coerce(range);
  return coerced ? coerced.version : null;
}
