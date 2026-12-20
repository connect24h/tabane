import type { Config } from '../config/schema.ts';
import { TabaneError } from '../core/errors.ts';
import { dayIn } from '../core/time.ts';
import { MAX_WORK_RESULTS_BYTES, type WorkResults } from '../core/work-results.ts';
import { encrypt } from '../crypto/age.ts';
import { readBoundedFile } from '../io/files.ts';
import type { CollectionStore } from '../storage/store.ts';
import type { AppContext } from './context.ts';
import { collectionKeys } from './keys.ts';
import { openConfiguredStore } from './store.ts';

/** Reads the file supplied to the work-results command within the document size limit. */
export async function readWorkResultsInput(path: string, platform: string): Promise<Uint8Array> {
  try {
    return await readBoundedFile(path, platform, MAX_WORK_RESULTS_BYTES);
  } catch {
    throw new TabaneError(
      'CONFIG_INVALID',
      'Cannot read work results input: expected a readable file of at most 4 MiB',
    );
  }
}

/** Publishes one validated snapshot using the same recipients as encrypted monthly ledgers. */
export async function publishWorkResults(config: Config, ctx: AppContext, results: WorkResults): Promise<boolean> {
  if (!config.encryption.enabled)
    throw new TabaneError('CONFIG_INVALID', 'Work results publication requires encryption');
  const text = JSON.stringify(results);
  if (Buffer.byteLength(text, 'utf8') > MAX_WORK_RESULTS_BYTES) {
    throw new TabaneError('CONFIG_INVALID', 'Invalid work results: serialized document exceeds 4 MiB');
  }
  const { recipients } = await collectionKeys(config.encryption, ctx.environment.platform);
  const ciphertext = await encrypt(text, recipients);
  const store = openConfiguredStore(config, ctx);
  const message = `work: ${config.env} ${dayIn(ctx.now(), config.timeZone)}`;
  const publish = (locked: CollectionStore) => locked.publishWork(config.env, message, ciphertext);
  return store.withWriteLock === undefined ? publish(store) : store.withWriteLock(publish);
}
