import generate from '@babel/generator';
import type * as t from '@babel/types';

// @babel/generator has a CJS default-export quirk under ESM.
const generateFn = (
  (generate as unknown as { default?: typeof generate }).default ?? generate
) as typeof generate;

export function astSourceSnippet(node: t.Node): string {
  try {
    return generateFn(node, { concise: true, comments: false }).code;
  } catch {
    return node.type;
  }
}

export function identifierName(key: t.Node): string | null {
  if (key.type === 'Identifier') return key.name;
  if (key.type === 'StringLiteral') return key.value;
  return null;
}

export function stringLiteralValue(node: t.Node): string | null {
  if (node.type === 'StringLiteral') return node.value;
  if (node.type === 'TemplateLiteral' && node.expressions.length === 0 && node.quasis.length === 1) {
    return node.quasis[0]!.value.cooked ?? null;
  }
  return null;
}

export function literalValue(node: t.Node): string | number | boolean | null | undefined {
  switch (node.type) {
    case 'StringLiteral':
      return node.value;
    case 'NumericLiteral':
      return node.value;
    case 'BooleanLiteral':
      return node.value;
    case 'NullLiteral':
      return null;
    default:
      return undefined;
  }
}

export function findProperty(obj: t.ObjectExpression, name: string): t.ObjectProperty | null {
  for (const prop of obj.properties) {
    if (prop.type === 'ObjectProperty' && identifierName(prop.key) === name) {
      return prop;
    }
  }
  return null;
}
