// Reading config.json. Failures throw a TabaneError whose message lists the paths of the problems
// and what was expected, never the values, so the message is safe to paste into a bug report.

import { readFile, stat } from 'node:fs/promises';
import { TabaneError } from '../core/errors.ts';
import { describeIssues } from '../core/issues.ts';
import { createConfigSchema, type Config, type ConfigSchemaDeps } from './schema.ts';
import { findSecretLikeValues } from './secrets.ts';

/** A config file is a few hundred bytes; anything this large is not one. */
const MAX_CONFIG_BYTES = 1024 * 1024;

const BYTE_ORDER_MARK = 0xfeff;

export type LoadConfigDeps = ConfigSchemaDeps;

function invalid(where: string, lines: readonly string[]): TabaneError {
  return new TabaneError('CONFIG_INVALID', `${where} is invalid:\n${lines.map((line) => `  - ${line}`).join('\n')}`);
}

/**
 * Parses an already-decoded config document. `where` names the document in error messages.
 * @throws TabaneError CONFIG_INVALID
 */
export function parseConfig(raw: unknown, deps: ConfigSchemaDeps, where = 'config'): Config {
  const secrets = findSecretLikeValues(raw);
  if (secrets.length > 0) {
    throw invalid(
      where,
      secrets.map((path) => `${path}: looks like a secret or URL; put it in a file (mode 600) and reference the file`),
    );
  }
  const result = createConfigSchema(deps).safeParse(raw);
  if (!result.success) throw invalid(where, describeIssues(result.error.issues));
  return result.data;
}

function errorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) return undefined;
  return typeof error.code === 'string' ? error.code : undefined;
}

/**
 * Reads and parses config.json.
 * @throws TabaneError CONFIG_MISSING when the file does not exist, CONFIG_INVALID otherwise
 */
export async function loadConfig(path: string, deps: LoadConfigDeps): Promise<Config> {
  let text: string;
  try {
    const info = await stat(path);
    if (!info.isFile()) throw invalid(path, ['(root): is not a regular file']);
    if (info.size > MAX_CONFIG_BYTES) throw invalid(path, ['(root): is larger than 1 MiB']);
    text = await readFile(path, 'utf-8');
  } catch (error) {
    if (error instanceof TabaneError) throw error;
    const code = errorCode(error);
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      throw new TabaneError('CONFIG_MISSING', `No config at ${path}. Run "tabane init" first.`);
    }
    throw new TabaneError('CONFIG_INVALID', `Cannot read ${path} (${code ?? 'unknown error'})`);
  }

  // Editors on Windows may save a byte order mark, which JSON.parse rejects.
  if (text.charCodeAt(0) === BYTE_ORDER_MARK) text = text.slice(1);
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    // The SyntaxError message quotes the surrounding text, which may contain a pasted secret.
    throw invalid(path, ['(root): is not valid JSON']);
  }
  return parseConfig(raw, deps, path);
}
