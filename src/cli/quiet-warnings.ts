// Node 22 marks node:sqlite (used to read Antigravity's conversation databases) as experimental.
// Suppress that warning alone and pass all others to Node's own handlers.

const handlers = process.listeners('warning');
process.removeAllListeners('warning');
process.on('warning', (warning) => {
  if (warning.name === 'ExperimentalWarning' && warning.message.includes('SQLite')) return;
  for (const handler of handlers) handler(warning);
});
