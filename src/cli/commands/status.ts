import { loadAppConfig } from '../../app/config.ts';
import { localStatus } from '../../app/status.ts';
import { formatAccount } from '../../core/goals/accounts.ts';
import { dayIn } from '../../core/time.ts';
import { parseOptions } from '../args.ts';
import type { CliIO } from '../io.ts';
import { incompleteReadWarnings } from './collect.ts';

/** "14:00" for a reset later today, "10 Dec 02:00" otherwise: a weekly window needs the date. */
export function formatReset(resetsAt: string | null, now: Date, timeZone: string): string {
  if (resetsAt === null) return 'unknown';
  const at = new Date(resetsAt);
  const sameDay = dayIn(at, timeZone) === dayIn(now, timeZone);
  return new Intl.DateTimeFormat('en-GB', {
    timeZone,
    ...(sameDay ? {} : { day: 'numeric', month: 'short' }),
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(at);
}

/** Prints local windows on stdout, notes and failures on stderr; returns 2 at the warning threshold. */
export async function statusCommand(args: readonly string[], io: CliIO): Promise<number> {
  const { values } = parseOptions(args, { json: { type: 'boolean' }, ledger: { type: 'boolean' } });
  if (values.help) {
    io.stdout.write(
      'Usage: tabane status [--ledger] [--json]\nShow local rate-limit windows by account. With --ledger, include readings already on disk. Exit 2 when any window reaches the warning threshold.\n',
    );
    return 0;
  }
  const config = await loadAppConfig(io.context);
  const status = await localStatus(config, io.context, { ledger: values.ledger === true });
  if (values.json) {
    // The JSON carries windows and failures; stderr stays empty for scripts.
    io.stdout.write(`${JSON.stringify(status)}\n`);
  } else {
    const warnings = [...status.failures, ...incompleteReadWarnings(status)];
    for (const warning of warnings) io.stderr.write(`Warning: ${warning}\n`);
    if (status.windows.length === 0)
      io.stderr.write(
        `No rate-limit windows seen ${values.ledger ? 'locally or in the ledger' : 'in the last 24 hours'}. For Claude, set up the status-line hook.\n`,
      );
    for (const window of status.windows) {
      const reset = formatReset(window.resetsAt, io.context.now(), config.timeZone);
      const account = formatAccount(window);
      const usage = window.usedPercent === null ? 'unknown' : `${Math.round(window.usedPercent)}%`;
      io.stdout.write(`${window.source} ${window.window}${account}  ${usage}  ${window.level}  resets ${reset}\n`);
    }
  }
  return status.warning ? 2 : status.failures.length > 0 ? 1 : 0;
}
