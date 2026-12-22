// Everything the app layer needs from the outside world, passed in explicitly so that use cases can
// be tested without touching the real clock, environment, network or processes.

import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { promisify } from 'node:util';
import type { Environment } from '../config/paths.ts';
import type { StoreDeps } from '../storage/store.ts';
import type { Fetch } from '../core/http.ts';

type StoreRun = StoreDeps['run'];
type RunOptions = Parameters<StoreRun>[2] & { readonly timeoutMs?: number };

/** Explicit clock, environment, networking and process dependencies for app use cases. */
export interface AppContext {
  readonly environment: Environment;
  /** The machine's IANA zone, used when the config sets none */
  readonly localTimeZone: string;
  /** The running collector's build version. */
  readonly collectorVersion?: string;
  readonly now: () => Date;
  readonly fetch: Fetch;
  readonly run: (cmd: string, args: readonly string[], options: RunOptions) => ReturnType<StoreRun>;
}

const execFileAsync = promisify(execFile);

/** The real context of the running process. Only the CLI calls this. */
export function processContext(collectorVersion: string): AppContext {
  return {
    environment: { platform: process.platform, homeDir: homedir(), variables: process.env },
    localTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    collectorVersion,
    now: () => new Date(),
    fetch: (url, init) => fetch(url, init),
    run: async (cmd, args, options) => {
      const env =
        options.env === undefined
          ? undefined
          : Object.fromEntries(
              Object.entries(options.env).filter((entry): entry is [string, string] => entry[1] !== undefined),
            );
      const { stdout } = await execFileAsync(cmd, [...args], {
        ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
        ...(env === undefined ? {} : { env }),
        maxBuffer: 16 * 1024 * 1024,
        windowsHide: true,
        timeout: options.timeoutMs ?? 10 * 60 * 1000,
        killSignal: options.timeoutMs === undefined ? 'SIGTERM' : 'SIGKILL',
      });
      return { stdout };
    },
  };
}
