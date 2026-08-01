import { readFile } from 'node:fs/promises';
import path from 'node:path';
import fg from 'fast-glob';
import { parse as babelParse } from '@babel/parser';
import _traverse from '@babel/traverse';
import type { File } from '@babel/types';
import type { ParseResult, ParsedSequelizeModel } from '@scandrix/shared-types';
import { extractFromDefineCall } from './extractors/define.extractor.js';
import { extractFromClassInit, extendsModel } from './extractors/class-init.extractor.js';
import { extractFromModuleScopeInit } from './extractors/module-init.extractor.js';
import { detectDecoratorModel } from './extractors/decorator.extractor.js';

// @babel/traverse ships CJS default export; ESM-interop dance.
const traverse = (
  (_traverse as unknown as { default?: typeof _traverse }).default ?? _traverse
) as typeof _traverse;

export interface ParseDirectoryOptions {
  /** Absolute path to the models directory. */
  modelsDir: string;
  /** Base directory used to compute relative file paths in results. */
  baseDir?: string;
  /** Extensions to consider. Defaults to .js/.ts/.mjs/.cjs (no .d.ts). */
  extensions?: string[];
}

const DEFAULT_EXTENSIONS = ['js', 'ts', 'mjs', 'cjs'];

export async function parseModelsDirectory(options: ParseDirectoryOptions): Promise<ParseResult> {
  const { modelsDir, baseDir = modelsDir, extensions = DEFAULT_EXTENSIONS } = options;

  const pattern = `**/*.{${extensions.join(',')}}`;
  const files = await fg(pattern, {
    cwd: modelsDir,
    absolute: true,
    onlyFiles: true,
    // index.* files are typically the sequelize-cli model registry — they
    // import other models but don't define any themselves. Safe to skip.
    ignore: ['**/*.d.ts', '**/index.{js,ts,mjs,cjs}', '**/node_modules/**'],
  });

  const models: ParsedSequelizeModel[] = [];
  const failures: ParseResult['failures'] = [];

  for (const filePath of files) {
    try {
      const fileModels = await parseModelFile(filePath, baseDir);
      models.push(...fileModels);
    } catch (err) {
      failures.push({
        filePath: path.relative(baseDir, filePath).replace(/\\/g, '/'),
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return { models, failures };
}

export async function parseModelFile(
  absFilePath: string,
  baseDir: string,
): Promise<ParsedSequelizeModel[]> {
  const source = await readFile(absFilePath, 'utf8');
  const relativePath = path.relative(baseDir, absFilePath).replace(/\\/g, '/');

  const ast = parseSource(source, absFilePath);

  // Pass 1: collect every class in this file that extends Model. Their names
  // are the only legal targets for a `Name.init(...)` module-scope call.
  const modelClassNames = new Set<string>();
  traverse(ast, {
    ClassDeclaration(p) {
      if (p.node.id && extendsModel(p.node.superClass)) {
        modelClassNames.add(p.node.id.name);
      }
    },
  });

  const models: ParsedSequelizeModel[] = [];
  // Tracks which Model-extending classes have already produced a model in
  // this file (so we don't double-count when both module-scope init and the
  // class-declaration visitor would match).
  const consumedClassNames = new Set<string>();

  traverse(ast, {
    CallExpression(p) {
      // sequelize.define('Name', { ... }, { ... })
      const fromDefine = extractFromDefineCall(p, relativePath);
      if (fromDefine) {
        models.push(fromDefine);
        return;
      }

      // ClassName.init({...}, {...}) at module scope — the most common
      // Sequelize 6 pattern in production codebases.
      const fromModuleInit = extractFromModuleScopeInit(p, relativePath, modelClassNames);
      if (fromModuleInit) {
        models.push(fromModuleInit);
        // The class declaration might use a different name from the resolved
        // modelName (the latter is read from options.modelName). Track both.
        const calleeObject = p.node.callee.type === 'MemberExpression' ? p.node.callee.object : null;
        if (calleeObject && calleeObject.type === 'Identifier') {
          consumedClassNames.add(calleeObject.name);
        }
        consumedClassNames.add(fromModuleInit.modelName);
      }
    },

    ClassDeclaration(p) {
      // Skip classes already handled by a module-scope init call upstream.
      if (p.node.id && consumedClassNames.has(p.node.id.name)) return;

      // class Foo extends Model { static init(...) } — full column data
      const fromInit = extractFromClassInit(p, relativePath);
      if (fromInit) {
        models.push(fromInit);
        return;
      }

      // @Table class Foo extends Model { @Column ... } — shallow detect only
      const fromDecorator = detectDecoratorModel(p.node, relativePath);
      if (fromDecorator) models.push(fromDecorator);
    },

    ClassExpression(p) {
      const fromDecorator = detectDecoratorModel(p.node, relativePath);
      if (fromDecorator) models.push(fromDecorator);
    },
  });

  return models;
}

function parseSource(source: string, filePath: string): File {
  const isTs = /\.(ts|tsx|mts|cts)$/.test(filePath);
  return babelParse(source, {
    sourceType: 'unambiguous',
    allowReturnOutsideFunction: true,
    allowImportExportEverywhere: true,
    errorRecovery: true,
    plugins: [
      'classProperties',
      'classPrivateProperties',
      'classPrivateMethods',
      'decorators-legacy',
      'optionalChaining',
      'nullishCoalescingOperator',
      'objectRestSpread',
      'dynamicImport',
      'topLevelAwait',
      ...(isTs ? (['typescript'] as const) : (['flow'] as const)),
    ],
  });
}
