// Enforces the import rules in docs/ARCHITECTURE.md: imports point downward only.
import { readdirSync, readFileSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { dirname, join, relative } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

const SRC = join(import.meta.dirname, '..', 'src');
const manifest = z
  .object({ dependencies: z.record(z.string(), z.string()) })
  .parse(JSON.parse(readFileSync(join(SRC, '..', 'package.json'), 'utf-8')));
const DEPENDENCIES = Object.keys(manifest.dependencies);

interface LayerRule {
  readonly layers: readonly string[];
  readonly packages: readonly string[];
  readonly builtins: boolean;
  readonly dynamic: boolean;
}

const RULES: Readonly<Record<string, LayerRule>> = {
  core: { layers: [], packages: ['zod'], builtins: false, dynamic: false },
  io: { layers: ['core'], packages: [], builtins: true, dynamic: false },
  sources: { layers: ['core', 'io'], packages: DEPENDENCIES, builtins: true, dynamic: false },
  storage: { layers: ['core', 'io'], packages: DEPENDENCIES, builtins: true, dynamic: false },
  crypto: { layers: ['core', 'io'], packages: DEPENDENCIES, builtins: true, dynamic: false },
  config: { layers: ['core', 'io'], packages: DEPENDENCIES, builtins: true, dynamic: false },
  dashboard: { layers: ['core', 'io'], packages: DEPENDENCIES, builtins: true, dynamic: false },
  app: {
    layers: ['core', 'io', 'sources', 'storage', 'crypto', 'config', 'dashboard'],
    packages: DEPENDENCIES,
    builtins: true,
    dynamic: true,
  },
  cli: { layers: ['app', 'core'], packages: DEPENDENCIES, builtins: true, dynamic: true },
};

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.(?:[cm]?[jt]s|tsx)$/.test(entry.name) && !entry.name.endsWith('.test.ts') ? [path] : [];
  });
}

function moduleArgument(node: ts.Node): ts.Node | undefined {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return node.moduleSpecifier;
  if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) return node.argument.literal;
  if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
    return node.moduleReference.expression;
  }
  if (
    ts.isCallExpression(node) &&
    (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
      (ts.isIdentifier(node.expression) && node.expression.text === 'require'))
  ) {
    return node.arguments[0];
  }
  return undefined;
}

function importViolation(file: string, specifier: string, rule: LayerRule): string | undefined {
  const layer = relative(SRC, file).split(/[\\/]/)[0];
  if (specifier.startsWith('.')) {
    const target = relative(SRC, join(dirname(file), specifier)).split(/[\\/]/)[0] ?? '';
    return target === layer || rule.layers.includes(target) ? undefined : `forbidden layer import '${specifier}'`;
  }
  if (isBuiltin(specifier)) {
    return specifier.startsWith('node:') && rule.builtins ? undefined : `forbidden built-in import '${specifier}'`;
  }
  const packageName = specifier
    .split('/')
    .slice(0, specifier.startsWith('@') ? 2 : 1)
    .join('/');
  return rule.packages.includes(packageName) ? undefined : `forbidden package import '${specifier}'`;
}

function checkImports(file: string, text: string): readonly string[] {
  const rel = relative(SRC, file);
  const found = RULES[rel.split(/[\\/]/)[0] ?? ''];
  if (!found) return [`${rel}: unknown layer`];
  // Narrowing does not carry into the nested visitor below, so keep the checked value in a const.
  const rule: LayerRule = found;
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const violations: string[] = [];
  // Only this loader executes user-configured plugin paths, which cannot be string literals.
  const allowDynamic = rule.dynamic || file === join(SRC, 'sources', 'plugin.ts');

  function visit(node: ts.Node): void {
    const argument = moduleArgument(node);
    const dynamic = ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword;
    const violation =
      argument && ts.isStringLiteral(argument)
        ? importViolation(file, argument.text, rule)
        : dynamic && !allowDynamic
          ? 'non-literal dynamic import is forbidden'
          : undefined;
    if (violation) {
      const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source));
      violations.push(`${rel}:${line + 1}:${character + 1}: ${violation}`);
    }
    ts.forEachChild(node, visit);
  }

  visit(source);
  return violations;
}

describe('layer imports', () => {
  for (const file of sourceFiles(SRC)) {
    it(`${relative(SRC, file)} imports only allowed modules`, () => {
      expect(checkImports(file, readFileSync(file, 'utf-8'))).toEqual([]);
    });
  }
});

describe('layer checker self-tests', () => {
  it.each([
    ['core', "import 'node:fs';", 'forbidden built-in'],
    ['core', "import { x } from '../storage/x.ts';", 'forbidden layer'],
    ['cli', "import { x } from '../sources/x.ts';", 'forbidden layer'],
    ['cli', "import '../io/files.ts';", 'forbidden layer'],
    ['io', "import '../app/files.ts';", 'forbidden layer'],
    ['io', "import 'zod';", 'forbidden package'],
    ['core', 'import(modulePath);', 'non-literal dynamic import'],
    ['sources', "require('fs');", 'forbidden built-in'],
  ])('reports a violation in %s: %s', (layer, text, message) => {
    expect(checkImports(join(SRC, layer, 'example.ts'), text)).toEqual([expect.stringContaining(message)]);
  });

  it.each([
    "import { x } from '../storage/x.ts';",
    "import '../storage/x.ts';",
    "export { x } from '../storage/x.ts';",
    "import type { X } from '../storage/x.ts';",
    "export type { X } from '../storage/x.ts';",
    "export * from '../storage/x.ts';",
    "import('../storage/x.ts');",
    "type X = import('../storage/x.ts').X;",
    "require('../storage/x.ts');",
    "import x = require('../storage/x.ts');",
  ])('checks the module reference in %s', (text) => {
    expect(checkImports(join(SRC, 'core', 'example.ts'), text)).toEqual([expect.stringContaining('forbidden layer')]);
  });

  it('accepts a clean snippet and ignores import-like comments and strings', () => {
    const text = `
      import { z } from 'zod';
      import type { X } from './x.ts';
      export type { Y } from './y.ts';
      // import 'node:fs';
      const example = "require('fs')";
    `;
    expect(checkImports(join(SRC, 'core', 'example.ts'), text)).toEqual([]);
  });

  it.each(['sources', 'storage', 'crypto', 'config', 'dashboard'])('rejects computed imports in %s', (layer) => {
    expect(checkImports(join(SRC, layer, 'example.ts'), 'import(modulePath);')).toEqual([
      expect.stringContaining('non-literal dynamic import'),
    ]);
  });

  it.each(['sources/plugin.ts', 'app/example.ts', 'cli/example.ts'])('allows computed imports in %s', (file) => {
    expect(checkImports(join(SRC, file), 'import(modulePath);')).toEqual([]);
  });

  it.each([
    ['core', "import 'age-encryption';"],
    ['core', "require('fs');"],
    ['sources', "import 'fs/promises';"],
    ['sources', "import 'vitest';"],
    ['sources', "import '@unknown/package';"],
    ['core', "import('node:fs');"],
    ['sources', "import 'node:unknown';"],
    ['sources', "import '../../outside.ts';"],
    ['sources/nested', 'import(modulePath);'],
    ['sources/nested', "import('../plugin.ts').then(() => import(modulePath));"],
  ])('rejects a forbidden module in %s: %s', (layer, text) => {
    expect(checkImports(join(SRC, layer, 'example.ts'), text)).not.toEqual([]);
  });

  it.each([
    ['sources', "import 'node:fs/promises';"],
    ['crypto', "import 'age-encryption';"],
    ['config', "import 'zod';"],
    ['core', "import 'zod/v4';"],
    ['cli', "import '../app/x.ts'; import '../core/x.ts';"],
    ['app', "import '../sources/x.ts'; import '../dashboard/x.ts';"],
    ['io', "import '../core/rules.ts'; import 'node:fs/promises';"],
    ['sources', "import '../io/files.ts';"],
  ])('accepts allowed modules in %s: %s', (layer, text) => {
    expect(checkImports(join(SRC, layer, 'example.ts'), text)).toEqual([]);
  });
});
