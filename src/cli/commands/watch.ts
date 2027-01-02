import { setTimeout } from 'node:timers/promises';
import { z } from 'zod';
import { loadAppConfig } from '../../app/config.ts';
import { hasNotificationChannels, watchOnce } from '../../app/watch.ts';
import { TabaneError } from '../../core/errors.ts';
import { integerOption, parseInput, parseOptions } from '../args.ts';
import { printError } from '../errors.ts';
import type { CliIO } from '../io.ts';

/** Checks windows sequentially, with an abortable delay after each completed check. */
export async function watchCommand(args: readonly string[], io: CliIO): Promise<number> {
  const { values } = parseOptions(args, {
    once: { type: 'boolean' },
    ledger: { type: 'boolean' },
    interval: { type: 'string', default: '15' },
  });
  if (values.help) {
    io.stdout.write(
      'Usage: tabane watch [--once] [--ledger] [--interval <minutes>]\n' +
        'Notify when local account windows reach caution or critical thresholds. Default interval: 15 minutes.\n' +
        '--ledger checks all machines in shared storage using the dashboard identity.\n' +
        '--once checks once and exits with code 1 if the check fails or a notification cannot be delivered.\n',
    );
    return 0;
  }
  const { interval } = parseInput(z.object({ interval: integerOption(Math.floor(2_147_483_647 / 60_000)) }), values);
  const config = await loadAppConfig(io.context);
  if (!hasNotificationChannels(config, io.context)) {
    io.stderr.write('No notification channels configured (notify.*); watch will not send alerts.\n');
  }
  while (!io.signal?.aborted) {
    const result = await watchOnce(config, io.context, { ledger: values.ledger === true }).catch((error: unknown) => {
      // Sync failures and lock timeouts are usually temporary; anything else still ends the command.
      if (values.once || !(error instanceof TabaneError) || error.code !== 'STORAGE_FAILED') {
        throw error;
      }
      printError(error, io);
      return { sent: [], errors: ['check failed; retrying at the next interval.'], deliveryFailed: false };
    });
    for (const sent of result.sent) io.stdout.write(`${sent}\n`);
    for (const error of result.errors) io.stderr.write(`Warning: ${error}\n`);
    // A scheduler sees only the exit code, so an undelivered alert must not look like a successful run.
    if (values.once) return result.deliveryFailed ? 1 : 0;
    if (io.signal?.aborted) break;
    try {
      await setTimeout(interval * 60_000, undefined, { signal: io.signal });
    } catch (error) {
      if (!io.signal?.aborted) throw error;
    }
  }
  return 0;
}
