import { configPath } from '../config/paths.ts';
import { loadConfig } from '../config/load.ts';
import type { Config } from '../config/schema.ts';
import type { AppContext } from './context.ts';

/** Parsed machine configuration exposed to CLI callers through the app layer. */
export type { Config } from '../config/schema.ts';

/** Loads this machine's config from the standard location (TABANE_CONFIG_DIR or the XDG / AppData default). */
export async function loadAppConfig(ctx: AppContext): Promise<Config> {
  return loadConfig(configPath(ctx.environment), {
    platform: ctx.environment.platform,
    homeDir: ctx.environment.homeDir,
    localTimeZone: ctx.localTimeZone,
  });
}

/** The path loadAppConfig reads, for messages such as "edit <path>". */
export function appConfigPath(ctx: AppContext): string {
  return configPath(ctx.environment);
}
