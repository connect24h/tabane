import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, ServerResponse } from 'node:http';
import type { IncomingMessage, Server } from 'node:http';
import { Socket } from 'node:net';
import { CONTENT_SECURITY_POLICY } from './policy.ts';

/** Dependencies and binding options for a loopback-only dashboard server. */
export interface ServerOptions {
  readonly port: number;
  readonly render: () => Promise<string>;
  readonly host?: '127.0.0.1';
}

/** Running local dashboard and its asynchronous, idempotent shutdown. */
export interface DashboardServer {
  readonly url: string;
  close(): Promise<void>;
}

interface ServerContext {
  readonly render: () => Promise<string>;
  readonly port: number;
  readonly token: Buffer;
}

function hasToken(target: string | undefined, token: Buffer): boolean {
  if (!target?.startsWith('/?token=')) return false;
  const supplied = Buffer.from(target.slice('/?token='.length));
  return supplied.length === token.length && timingSafeEqual(supplied, token);
}

function setHeaders(response: ServerResponse): void {
  response.setHeader('Content-Security-Policy', CONTENT_SECURITY_POLICY);
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Referrer-Policy', 'no-referrer');
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('X-Frame-Options', 'DENY');
  response.setHeader('Content-Type', 'text/html; charset=utf-8');
}

function rejectRequest(request: IncomingMessage, response: ServerResponse, context: ServerContext): boolean {
  const hosts = request.rawHeaders.filter(
    (_, index) => index % 2 === 0 && request.rawHeaders[index]?.toLowerCase() === 'host',
  );
  if (
    hosts.length !== 1 ||
    (request.headers.host !== `127.0.0.1:${context.port}` && request.headers.host !== `localhost:${context.port}`)
  ) {
    response.writeHead(421).end('Misdirected request.');
    return true;
  }
  if (request.method !== 'GET') {
    response.setHeader('Allow', 'GET');
    response.writeHead(405).end('Method not allowed.');
    return true;
  }
  if (!hasToken(request.url, context.token)) {
    response.writeHead(404).end();
    return true;
  }
  return false;
}

async function serve(request: IncomingMessage, response: ServerResponse, context: ServerContext): Promise<void> {
  setHeaders(response);
  if (rejectRequest(request, response, context)) return;
  try {
    const html = await context.render();
    response.writeHead(200).end(html);
  } catch {
    response.writeHead(500).end('Unable to render dashboard.');
  }
}

function listen(server: Server, port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.removeListener('error', reject);
      resolve();
    });
  });
}

function assertLoopbackHost(host: unknown): void {
  // JavaScript callers can supply values outside the public TypeScript union.
  if (host !== undefined && host !== '127.0.0.1') throw new Error('Dashboard host must be 127.0.0.1.');
}

/** Starts a token-authenticated loopback server with explicit same-port Host checks. */
export async function startServer(options: ServerOptions): Promise<DashboardServer> {
  assertLoopbackHost(options.host);
  if (!Number.isInteger(options.port) || options.port < 0 || options.port > 65535)
    throw new Error('Invalid dashboard port.');
  let port = options.port;
  const token = randomBytes(24).toString('base64url');
  const tokenBytes = Buffer.from(token);
  const server = createServer((request, response) => {
    void serve(request, response, { render: options.render, port, token: tokenBytes });
  });
  // Node routes CONNECT separately; it must receive the same method and Host checks.
  server.on('connect', (request, socket) => {
    if (!(socket instanceof Socket)) {
      socket.destroy();
      return;
    }
    const response = new ServerResponse(request);
    response.assignSocket(socket);
    response.once('finish', () => {
      socket.end();
    });
    void serve(request, response, { render: options.render, port, token: tokenBytes });
  });
  await listen(server, port);
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('Dashboard failed to bind.');
  port = address.port;
  let closing: Promise<void> | undefined;
  return {
    url: `http://127.0.0.1:${port}/?token=${token}`,
    close: () => {
      closing ??= new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) reject(error);
          else resolve();
        });
      });
      return closing;
    },
  };
}
