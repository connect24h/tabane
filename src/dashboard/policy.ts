import { createHash } from 'node:crypto';
import { CLIENT_SCRIPT } from './client.ts';

/** Meta policy authorizing exactly the fixed client script; frame-ancestors is HTTP-only. */
export const META_CONTENT_SECURITY_POLICY = `default-src 'none'; style-src 'unsafe-inline'; script-src 'sha256-${createHash('sha256').update(CLIENT_SCRIPT).digest('base64')}'; img-src data:; base-uri 'none'; form-action 'none'`;
/** HTTP policy additionally forbidding embedding of the local dashboard. */
export const CONTENT_SECURITY_POLICY = `${META_CONTENT_SECURITY_POLICY}; frame-ancestors 'none'`;
