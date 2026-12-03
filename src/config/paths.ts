// Where tabane keeps its config and its local state. Everything that depends on the machine (the
// platform, the home directory, environment variables) is passed in, so these functions are pure
// and the Windows rules can be tested on any machine.

import { posix } from 'node:path';
import { expandHome, pathModule } from '../io/paths.ts';
import { TabaneError } from '../core/errors.ts';

/** The parts of the process environment that decide file locations. */
export interface Environment {
  /** `process.platform` */
  readonly platform: string;
  /** `os.homedir()` */
  readonly homeDir: string;
  /** `process.env` */
  readonly variables: Readonly<Record<string, string | undefined>>;
}

const APP = 'tabane';

/** Reads an explicit override such as TABANE_CONFIG_DIR. A relative override is a mistake, not a hint. */
function override(environment: Environment, name: string): string | undefined {
  const value = environment.variables[name];
  if (value === undefined || value === '') return undefined;
  const path = pathModule(environment.platform);
  const expanded = expandHome(value, environment.homeDir, environment.platform);
  if (!path.isAbsolute(expanded)) {
    throw new TabaneError('CONFIG_INVALID', `${name} must be an absolute path or start with ~/`);
  }
  return path.normalize(expanded);
}

/**
 * Reads an XDG base directory variable. The XDG Base Directory Specification says relative values
 * are invalid and must be ignored, so they fall back to the default instead of failing.
 */
function xdg(environment: Environment, name: string): string | undefined {
  const value = environment.variables[name];
  return value !== undefined && posix.isAbsolute(value) ? value : undefined;
}

/**
 * The directory holding config.json: TABANE_CONFIG_DIR, else %APPDATA%\tabane on Windows, else
 * $XDG_CONFIG_HOME/tabane, else ~/.config/tabane (also on macOS, like most command-line tools).
 */
export function configDir(environment: Environment): string {
  const path = pathModule(environment.platform);
  const explicit = override(environment, 'TABANE_CONFIG_DIR');
  if (explicit !== undefined) return explicit;
  if (environment.platform === 'win32') {
    const appData = environment.variables.APPDATA;
    return path.join(
      appData && path.isAbsolute(appData) ? appData : path.join(environment.homeDir, 'AppData', 'Roaming'),
      APP,
    );
  }
  return path.join(xdg(environment, 'XDG_CONFIG_HOME') ?? path.join(environment.homeDir, '.config'), APP);
}

/**
 * The directory for machine-local state that is not configuration (for example the OpenRouter
 * credit history): TABANE_STATE_DIR, else %LOCALAPPDATA%\tabane on Windows, else
 * $XDG_STATE_HOME/tabane, else ~/.local/state/tabane.
 */
export function stateDir(environment: Environment): string {
  const path = pathModule(environment.platform);
  const explicit = override(environment, 'TABANE_STATE_DIR');
  if (explicit !== undefined) return explicit;
  if (environment.platform === 'win32') {
    const localAppData = environment.variables.LOCALAPPDATA;
    return path.join(
      localAppData && path.isAbsolute(localAppData) ? localAppData : path.join(environment.homeDir, 'AppData', 'Local'),
      APP,
    );
  }
  return path.join(xdg(environment, 'XDG_STATE_HOME') ?? path.join(environment.homeDir, '.local', 'state'), APP);
}

/** The default location of config.json. */
export function configPath(environment: Environment): string {
  return pathModule(environment.platform).join(configDir(environment), 'config.json');
}
