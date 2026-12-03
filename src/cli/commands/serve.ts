import { z } from 'zod';
import { loadAppConfig } from '../../app/config.ts';
import { serveDashboard } from '../../app/report.ts';
import { integerOption, parseInput, parseOptions } from '../args.ts';
import type { CliIO } from '../io.ts';

async function waitForStop(signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return;
  await new Promise<void>((resolve) =>
    signal?.addEventListener(
      'abort',
      () => {
        resolve();
      },
      { once: true },
    ),
  );
}

/** Serves the dashboard until the executable's stop signal and then closes its listener. */
export async function serveCommand(args: readonly string[], io: CliIO): Promise<number> {
  const { values } = parseOptions(args, { port: { type: 'string', default: '7420' } });
  if (values.help) {
    io.stdout.write(
      'Usage: tabane serve [--port <n>]\nServe the dashboard locally until SIGINT or SIGTERM (default port: 7420).\n',
    );
    return 0;
  }
  const { port } = parseInput(z.object({ port: integerOption(65535, 0) }), values);
  if (io.signal?.aborted) return 0;
  const server = await serveDashboard(await loadAppConfig(io.context), io.context, port);
  try {
    io.stdout.write(`${server.url}\n`);
    await waitForStop(io.signal);
  } finally {
    await server.close();
  }
  return 0;
}
