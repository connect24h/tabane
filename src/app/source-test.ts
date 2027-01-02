// `tabane source test`: runs a declarative definition once against local files so a user can
// check the field mapping before adding it to the config. Nothing is written.

import type { UsageEvent } from '../core/usage.ts';
import { loadDeclarativeSource } from '../sources/declarative/definition.ts';
import { testDeclarativeSource, type DeclarativeScanStats } from '../sources/declarative/reader.ts';
import { isValidTimeZone } from '../core/time.ts';
import { loadAppConfig } from './config.ts';
import type { AppContext } from './context.ts';

/** A declarative source identifier, scan diagnostics and a small usage sample. */
export interface SourceTestResult {
  readonly id: string;
  readonly stats: DeclarativeScanStats;
  readonly sample: readonly UsageEvent[];
}

/** The configured time zone. A definition can be tried before this machine has a usable config. */
async function configuredTimeZone(ctx: AppContext): Promise<string> {
  try {
    return (await loadAppConfig(ctx)).timeZone;
  } catch {
    return isValidTimeZone(ctx.localTimeZone) ? ctx.localTimeZone : 'UTC';
  }
}

/** Runs a declarative source against recent local files without writing usage or state. */
export async function testSource(file: string, ctx: AppContext, days: number): Promise<SourceTestResult> {
  const definition = await loadDeclarativeSource(file);
  const now = ctx.now();
  const since = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
  const timeZone = await configuredTimeZone(ctx);
  const deps = { homeDir: ctx.environment.homeDir, timeZone };
  const result = await testDeclarativeSource(definition, { since, now }, deps);
  return { id: definition.id, ...result };
}
