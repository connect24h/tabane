import { join } from 'node:path';
import { z } from 'zod';
import { stateDir } from '../config/paths.ts';
import type { Config } from '../config/schema.ts';
import { workspaceLabelSchema, workspaceSourceSchema } from '../core/ledger/schema.ts';
import { SESSION_ID_PATTERN, sessionIdSchema } from '../core/usage.ts';
import { writePrivateFile } from '../io/files.ts';
import { readSecretFile } from '../io/secrets.ts';
import { lockSnapshot } from '../io/snapshot-lock.ts';
import { loadAppConfig } from './config.ts';
import type { AppContext } from './context.ts';

const MAX_MAPPINGS = 5000;
const MAX_STATE_BYTES = 2 * 1024 * 1024;
const MAPPING_TTL_MS = 90 * 24 * 60 * 60 * 1000;
const SNAPSHOT_TIMEOUT_MS = 1000;
const sessionIdInLabel = new RegExp(SESSION_ID_PATTERN, 'gi');

// herdr 0.9 snapshot and native session references, checked 2026-12-08:
// https://github.com/herdrdev/herdr/blob/master/docs/versions/0.9.0/website/src/content/docs/socket-api.mdx
const snapshotSchema = z.object({
  result: z.object({
    snapshot: z.object({
      agents: z.array(
        z.object({
          agent: z.string(),
          agent_session: z.object({ kind: z.string(), value: z.string() }).nullish(),
          workspace_id: z.string().min(1),
        }),
      ),
      workspaces: z.array(z.object({ workspace_id: z.string().min(1), label: z.string() })),
    }),
  }),
});
type Snapshot = z.infer<typeof snapshotSchema>['result']['snapshot'];

const mappingSchema = z.object({
  source: workspaceSourceSchema,
  sessionId: sessionIdSchema,
  label: workspaceLabelSchema,
  seenAt: z.number().int().nonnegative(),
});
const stateSchema = z.array(z.unknown()).max(MAX_MAPPINGS);
type Mapping = z.infer<typeof mappingSchema>;

function workspaceLabel(raw: string): string | undefined {
  const cleaned = raw
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '')
    .replace(sessionIdInLabel, '')
    .trim();
  return workspaceLabelSchema.safeParse(Array.from(cleaned).slice(0, 50).join('')).data;
}

function mappingsOf(snapshot: Snapshot, seenAt: number): Map<string, Mapping> {
  const labels = new Map(snapshot.workspaces.map(({ workspace_id, label }) => [workspace_id, workspaceLabel(label)]));
  const mappings = new Map<string, Mapping>();
  for (const { agent, agent_session, workspace_id } of snapshot.agents) {
    if (agent_session?.kind !== 'id') continue;
    const source = workspaceSourceSchema.safeParse(agent).data;
    const sessionId = sessionIdSchema.safeParse(agent_session.value).data;
    const label = labels.get(workspace_id);
    if (source !== undefined && sessionId !== undefined && label !== undefined) {
      mappings.set(`${source}:${sessionId}`, { source, sessionId, label, seenAt });
    }
  }
  return mappings;
}

async function readMappings(path: string, platform: string): Promise<readonly Mapping[]> {
  try {
    const text = await readSecretFile(path, platform, MAX_STATE_BYTES);
    const entries = stateSchema.safeParse(JSON.parse(text)).data ?? [];
    const mappings: Mapping[] = [];
    for (const entry of entries) {
      const parsed = mappingSchema.safeParse(entry);
      if (parsed.success) mappings.push(parsed.data);
    }
    return mappings;
  } catch {
    return [];
  }
}

async function sample(bin: string, run: AppContext['run']): Promise<Snapshot | undefined> {
  try {
    const { stdout } = await run(bin, ['api', 'snapshot'], { timeoutMs: SNAPSHOT_TIMEOUT_MS });
    return snapshotSchema.safeParse(JSON.parse(stdout)).data?.result.snapshot;
  } catch {
    return undefined;
  }
}

function isCurrent(entry: Mapping, now: number): boolean {
  return entry.seenAt >= now - MAPPING_TTL_MS;
}

async function saveMappings(
  path: string,
  ctx: AppContext,
  snapshot: Snapshot,
  now: number,
): Promise<readonly Mapping[]> {
  const fresh = mappingsOf(snapshot, now);
  const release = await lockSnapshot(path);
  try {
    const previous = await readMappings(path, ctx.environment.platform);
    if (previous.length === 0 && fresh.size === 0) return [];
    for (const entry of previous) {
      const key = `${entry.source}:${entry.sessionId}`;
      if (isCurrent(entry, now) && (fresh.get(key)?.seenAt ?? -1) < entry.seenAt) fresh.set(key, entry);
    }
    const retained = [...fresh.values()].sort((a, b) => b.seenAt - a.seenAt).slice(0, MAX_MAPPINGS);
    await writePrivateFile(path, `${JSON.stringify(retained)}\n`);
    return retained;
  } finally {
    await release();
  }
}

/** Refreshes private local mappings, falling back to the cache when herdr is unavailable. */
export async function captureHerdrWorkspaces(
  config: Config['sources']['herdr'],
  ctx: AppContext,
  now: Date,
): Promise<ReadonlyMap<string, string>> {
  if (!config.enabled) return new Map();
  try {
    const path = join(stateDir(ctx.environment), 'herdr-workspaces.json');
    const snapshot = await sample(config.bin ?? 'herdr', ctx.run);
    const stamp = now.getTime();
    const saved =
      snapshot === undefined ? undefined : await saveMappings(path, ctx, snapshot, stamp).catch(() => undefined);
    const retained = saved ?? (await readMappings(path, ctx.environment.platform));
    return new Map(
      retained
        .filter((entry) => isCurrent(entry, stamp))
        .map(({ source, sessionId, label }) => [`${source}:${sessionId}`, label]),
    );
  } catch {
    return new Map();
  }
}

/** Samples herdr from a status-line invocation when a valid config opts in. */
export async function captureHookWorkspaces(ctx: AppContext): Promise<void> {
  const config = await loadAppConfig(ctx).catch(() => undefined);
  if (config !== undefined) await captureHerdrWorkspaces(config.sources.herdr, ctx, ctx.now());
}
