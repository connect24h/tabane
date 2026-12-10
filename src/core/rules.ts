import { z } from 'zod';

/** Object keys excluded from externally supplied identifiers and field paths. */
export const RESERVED_OBJECT_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

/** Built-in source ids that declarative sources and plugins may not replace. */
export const RESERVED_SOURCE_IDS: ReadonlySet<string> = new Set(['claude', 'codex', 'agy', 'grok', 'openrouter']);

/**
 * Shapes of credentials a tabane user is likely to have at hand. URLs may carry secrets
 * including bearer credentials embedded in webhook URLs.
 */
const SECRET_PATTERNS: readonly RegExp[] = [
  /AGE-SECRET-KEY-1/i,
  /\bsk-[A-Za-z0-9_-]{16,}/,
  /\bxai-[A-Za-z0-9]{16,}/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/,
  /\bxox[abposr]-[A-Za-z0-9-]{16,}/,
  /\b[a-z][a-z0-9+.-]*:\/\//i,
];

/** Recognizes common credential formats and URLs that could carry bearer secrets. */
export function isSecretLike(value: string): boolean {
  return SECRET_PATTERNS.some((pattern) => pattern.test(value));
}

/** Named rclone remotes only; whitespace, control characters and option-like names are refused. */
export const rcloneRemoteSchema = z
  .string()
  .regex(
    /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}:[^\s\p{Cc}]{0,1024}$/u,
    'must be a named rclone remote without whitespace, such as "nas:tabane"',
  );

/** Git branches supported by both configuration and the storage backend. */
export const gitBranchSchema = z
  .string()
  .min(1)
  .max(100)
  .regex(/^[A-Za-z0-9_][A-Za-z0-9._/-]*$/)
  .refine(
    (branch) =>
      !branch.includes('..') &&
      !branch.includes('//') &&
      !branch.endsWith('/') &&
      !branch.endsWith('.') &&
      branch.split('/').every((part) => !part.startsWith('.') && !part.endsWith('.lock')),
    'must be a valid git branch name',
  );

const BECH32_ALPHABET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const BECH32_GENERATORS = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];

function validRecipientChecksum(value: string): boolean {
  const words = Array.from(value.slice(4), (character) => BECH32_ALPHABET.indexOf(character));
  const prefix = Array.from('age', (character) => character.charCodeAt(0));
  const expanded = [...prefix.map((code) => code >> 5), 0, ...prefix.map((code) => code & 31), ...words];
  let checksum = 1;
  for (const word of expanded) {
    const top = checksum >>> 25;
    checksum = ((checksum & 0x1ffffff) << 5) ^ word;
    for (const [index, generator] of BECH32_GENERATORS.entries()) {
      if ((top >>> index) & 1) checksum ^= generator;
    }
  }
  // 32 bytes use 52 five-bit words; the final four padding bits must be zero.
  return checksum === 1 && ((words[51] ?? -1) & 15) === 0;
}

/** Supported X25519 age recipients, including their Bech32 checksum and padding. */
export const ageRecipientSchema = z
  .string()
  .regex(/^age1[023456789acdefghjklmnpqrstuvwxyz]{58}$/, 'must be an age public key (age1...)')
  .refine(validRecipientChecksum, 'must be a valid X25519 age public key (age1...)');

/** Vendor-style model ids suitable for storage; paths, addresses and free text are excluded. */
export const storableModelSchema = z
  .string()
  .max(200)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:+-]{0,99}(?:\/[A-Za-z0-9][A-Za-z0-9._:+-]{0,99})?$/)
  .refine((name) => !RESERVED_OBJECT_KEYS.has(name), 'reserved name')
  .refine((name) => !isSecretLike(name), 'credential-like name');

/** Uses a model id when it is safe to store, otherwise the neutral name "unknown". */
export function storableModelName(name: string): string {
  return storableModelSchema.safeParse(name).data ?? 'unknown';
}

/** Identity used for operations that read every machine rather than publish one machine's data. */
export const DASHBOARD_IDENTITY = 'tabane-dashboard';

const DASHBOARD_AUTHORITY = /^https?:\/\/([^/?#]+)/i;
const CREDENTIAL_QUERY_NAME = /token|key|secret|sig|auth|password|pwd|passwd|code|credential|jwt|session|sid|bearer/i;
const CREDENTIAL_PATH_SEGMENT = /^[A-Za-z0-9._~+=-]{24,}$/;

function hasWebhookPath(host: string, path: string): boolean {
  const hostname = host.replace(/\.$/, '');
  if (hostname === 'hooks.slack.com') return /^\/services(?:\/|$)/i.test(path);
  return (
    /^(?:(?:canary|ptb)\.)?discord(?:app)?\.com$/.test(hostname) && /^\/api\/(?:v\d+\/)?webhooks(?:\/|$)/i.test(path)
  );
}

function hasCredentialFreeParts(suffix: string, url?: URL): boolean {
  // Use the original path as well as the normalized URL: the config still contains dot segments.
  const [, rawPath = '', query = '', fragment = ''] = /^([^?#]*)(?:\?([^#]*))?(?:#(.*))?$/.exec(suffix) ?? [];
  try {
    const path = decodeURIComponent(rawPath);
    if (path.includes(';') || decodeURIComponent(query).includes(';') || decodeURIComponent(fragment).includes('=')) {
      return false;
    }
    if (path.split('/').some((part) => isSecretLike(part) || CREDENTIAL_PATH_SEGMENT.test(part))) return false;
    if (
      url !== undefined &&
      (hasWebhookPath(url.hostname, path) || hasWebhookPath(url.hostname, decodeURIComponent(url.pathname)))
    ) {
      return false;
    }
    return ![...new URLSearchParams(query).keys()].some((name) => CREDENTIAL_QUERY_NAME.test(name));
  } catch {
    return false;
  }
}

/** Checks that an absolute dashboard link uses HTTP(S) without embedded credentials. */
export function isPublicDashboardUrl(href: string): boolean {
  const authority = DASHBOARD_AUTHORITY.exec(href);
  if (authority === null || authority[0].includes('@') || /[\s\p{Cc}\\]/u.test(href)) return false;
  const url = URL.parse(href);
  if (url === null || isSecretLike(href.slice(href.indexOf('://') + 3))) return false;
  return hasCredentialFreeParts(href.slice(authority[0].length), url);
}

/** Accepts dashboard-relative navigation and public HTTP(S) destinations. */
export function isSafeDashboardHref(href: string): boolean {
  if (href.startsWith('//') || /[\s\p{Cc}\\]/u.test(href)) return false;
  if (href.startsWith('/') || href.startsWith('./') || href.startsWith('../')) return hasCredentialFreeParts(href);
  return isPublicDashboardUrl(href);
}
