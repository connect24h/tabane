import './quiet-warnings.ts';
import { createInterface, type Interface } from 'node:readline/promises';
import { processContext } from '../app/context.ts';
import { main } from './main.ts';

async function run(): Promise<void> {
  const controller = new AbortController();
  let promptSession: Interface | undefined;
  const interactiveInit = process.argv[2] === 'init' && process.stdin.isTTY && process.stdout.isTTY;
  const stop = () => {
    controller.abort();
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    await main(process.argv.slice(2), {
      stdout: process.stdout,
      stderr: process.stderr,
      stdin: process.stdin,
      ...(interactiveInit
        ? {
            prompt: (question: string) => {
              promptSession ??= createInterface({ input: process.stdin, output: process.stdout });
              return promptSession.question(question, { signal: controller.signal });
            },
          }
        : {}),
      context: processContext(),
      signal: controller.signal,
      exitCode: (code) => {
        process.exitCode = code;
      },
    });
  } finally {
    promptSession?.close();
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
  }
}

const [major = 0, minor = 0] = process.version.slice(1).split('.').map(Number);
if (major < 22 || (major === 22 && minor < 13)) {
  process.stderr.write(`tabane requires Node.js 22.13 or later (found ${process.version})\n`);
  process.exitCode = 1;
} else {
  await run();
}
