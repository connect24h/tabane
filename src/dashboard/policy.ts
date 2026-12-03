import { createHash } from 'node:crypto';
import { TOGGLE_SCRIPT } from './toggle.ts';

/** Shared policy for the static document and the local HTTP response. */
export const CONTENT_SECURITY_POLICY = `default-src 'none'; style-src 'unsafe-inline'; script-src 'sha256-${createHash('sha256').update(TOGGLE_SCRIPT).digest('base64')}'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;
