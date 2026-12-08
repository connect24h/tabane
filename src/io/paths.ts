import { realpath } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, posix, relative, resolve, sep, win32 } from 'node:path';

/** Platform-specific path operations, including when tests model Windows on POSIX. */
export function pathModule(platform: string): typeof posix {
  return platform === 'win32' ? win32 : posix;
}

/** Expands a leading home shorthand and leaves other paths for the caller to validate. */
export function expandHome(value: string, homeDir: string, platform: string): string {
  if (value === '~') return homeDir;
  if (value.startsWith('~/') || (platform === 'win32' && value.startsWith('~\\'))) {
    return pathModule(platform).join(homeDir, value.slice(2));
  }
  return value;
}

/** Resolves symlinks in the longest existing prefix, so a missing child compares like its existing parent. */
async function resolved(path: string): Promise<string> {
  const absolute = resolve(path);
  const missing: string[] = [];
  for (let current = absolute; ; ) {
    try {
      return join(await realpath(current), ...missing.reverse());
    } catch {
      const parent = dirname(current);
      if (parent === current) return absolute;
      missing.push(basename(current));
      current = parent;
    }
  }
}

/** Compares resolved paths with case folding on macOS/Windows; missing paths use resolve. */
export async function isInsideDir(child: string, parent: string, platform = 'linux'): Promise<boolean> {
  const fold = (path: string): string => (platform === 'darwin' || platform === 'win32' ? path.toLowerCase() : path);
  const rel = relative(fold(await resolved(parent)), fold(await resolved(child)));
  return rel === '' || !(rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel));
}
