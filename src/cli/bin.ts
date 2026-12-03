import './quiet-warnings.ts';
import { processContext } from '../app/context.ts';
import { main } from './main.ts';

const controller = new AbortController();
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
    context: processContext(),
    signal: controller.signal,
    exitCode: (code) => {
      process.exitCode = code;
    },
  });
} finally {
  process.removeListener('SIGINT', stop);
  process.removeListener('SIGTERM', stop);
}
