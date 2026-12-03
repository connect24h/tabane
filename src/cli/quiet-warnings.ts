// Node 22 marks node:sqlite (used to read Antigravity's conversation databases) as experimental and
// prints a warning on every run. That line would break status-line output, so this module drops that
// one warning and passes every other warning to Node's own handlers. It must be the first import of
// bin.ts: ES modules evaluate in import order, so it runs before anything loads node:sqlite.

const handlers = process.listeners('warning');
process.removeAllListeners('warning');
process.on('warning', (warning) => {
  if (warning.name === 'ExperimentalWarning' && warning.message.includes('SQLite')) return;
  for (const handler of handlers) handler(warning);
});
