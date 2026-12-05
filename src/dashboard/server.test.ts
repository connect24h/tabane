import { request } from 'node:http';
import type { IncomingHttpHeaders } from 'node:http';
import { createConnection, createServer } from 'node:net';
import { describe, expect, it } from 'vitest';
import { CONTENT_SECURITY_POLICY } from './policy.ts';
import { renderDashboard } from './render.ts';
import { startServer } from './server.ts';
import { dashboardInput } from './test-fixtures.ts';

async function get(
  url: string,
  options: { readonly path?: string; readonly method?: string; readonly host?: string } = {},
) {
  return new Promise<{ status: number | undefined; headers: IncomingHttpHeaders; body: string }>((resolve, reject) => {
    const req = request(
      options.path === undefined ? url : new URL(options.path, url),
      {
        method: options.method ?? 'GET',
        headers: options.host === undefined ? {} : { Host: options.host },
      },
      (res) => {
        res.setEncoding('utf8');
        let body = '';
        res.on('data', (chunk: string) => {
          body += chunk;
        });
        res.on('end', () => {
          resolve({ status: res.statusCode, headers: res.headers, body });
        });
      },
    );
    req.on('error', reject);
    req.end();
  });
}

async function rawRequest(url: string, requestText: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ host: '127.0.0.1', port: Number(new URL(url).port) }, () => {
      socket.write(requestText);
    });
    socket.setEncoding('utf8');
    let response = '';
    socket.on('data', (chunk: string) => {
      response += chunk;
    });
    socket.on('end', () => {
      resolve(response);
    });
    socket.on('error', reject);
  });
}

describe('startServer', () => {
  it('requires an exact per-start token before rendering and returns empty 404 responses', async () => {
    let renders = 0;
    const options = {
      port: 0,
      render: () => {
        renders++;
        return Promise.resolve('private dashboard');
      },
    };
    const first = await startServer(options);
    const second = await startServer(options);
    try {
      const firstUrl = new URL(first.url);
      const token = firstUrl.searchParams.get('token');
      expect(token).toMatch(/^[A-Za-z0-9_-]{32}$/);
      expect(new URL(second.url).searchParams.get('token')).not.toBe(token);
      const wrong = token?.startsWith('a') ? `b${token.slice(1)}` : `a${token?.slice(1) ?? ''}`;
      for (const path of [
        '/',
        '/?token=',
        '/?token=wrong',
        `/?token=${wrong}`,
        `/?token=${token ?? ''}extra`,
        `/?token=${new URL(second.url).searchParams.get('token') ?? ''}`,
        `/?token=${token ?? ''}&extra=1`,
        `/?token=${token ?? ''}&token=${token ?? ''}`,
        `/other?token=${token ?? ''}`,
        `/?token=${encodeURIComponent('é'.repeat(16))}`,
      ]) {
        const response = await get(first.url, { path });
        expect(response.status).toBe(404);
        expect(response.body).toBe('');
      }
      expect(renders).toBe(0);
      expect((await get(first.url)).body).toBe('private dashboard');
      expect(renders).toBe(1);
    } finally {
      await first.close();
      await second.close();
    }
  });

  it('sends the same CSP as the rendered document', async () => {
    const server = await startServer({ port: 0, render: () => Promise.resolve(renderDashboard(dashboardInput())) });
    try {
      const response = await get(server.url);
      const meta = /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(response.body)?.[1];
      expect(meta).toBeDefined();
      expect(response.headers['content-security-policy']).toBe(`${meta ?? ''}; frame-ancestors 'none'`);
      expect(meta).not.toContain("script-src 'unsafe-inline'");
    } finally {
      await server.close();
    }
  });

  it('rejects CONNECT with the normal security headers and method policy', async () => {
    const server = await startServer({ port: 0, render: () => Promise.resolve('page') });
    const host = new URL(server.url).host;
    try {
      const response = await rawRequest(
        server.url,
        `CONNECT ${host} HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`,
      );
      expect(response).toMatch(/^HTTP\/1\.1 405 /);
      expect(response).toContain('Allow: GET');
      expect(response).toContain('X-Frame-Options: DENY');
    } finally {
      await server.close();
    }
  });

  it('rejects missing and duplicate Host headers even when one host is permitted', async () => {
    const server = await startServer({ port: 0, host: '127.0.0.1', render: () => Promise.resolve('page') });
    const host = new URL(server.url).host;
    try {
      for (const headers of [
        '',
        `Host: ${host}\r\nHost: evil.invalid\r\n`,
        `Host: evil.invalid\r\nHost: ${host}\r\n`,
      ]) {
        const response = await rawRequest(server.url, `GET / HTTP/1.0\r\n${headers}Connection: close\r\n\r\n`);
        expect(response).toMatch(/^HTTP\/1\.1 421 /);
      }
    } finally {
      await server.close();
    }
  });

  it('binds loopback with an ephemeral port, renders fresh HTML and sends security headers', async () => {
    let renders = 0;
    const server = await startServer({ port: 0, render: () => Promise.resolve(`<p>${++renders}</p>`) });
    try {
      expect(server.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/\?token=[A-Za-z0-9_-]{32}$/);
      const response = await get(server.url);
      expect(response.status).toBe(200);
      expect(response.body).toBe('<p>1</p>');
      expect(response.headers).toMatchObject({
        'content-security-policy': CONTENT_SECURITY_POLICY,
        'x-content-type-options': 'nosniff',
        'referrer-policy': 'no-referrer',
        'cache-control': 'no-store',
        'x-frame-options': 'DENY',
        'content-type': 'text/html; charset=utf-8',
      });
      expect((await get(server.url, { host: `localhost:${new URL(server.url).port}` })).body).toBe('<p>2</p>');
    } finally {
      await server.close();
    }
    await expect(get(server.url)).rejects.toThrow();
    await server.close();
  });

  it('returns 404, 405 and 421 without invoking render', async () => {
    let renders = 0;
    const server = await startServer({
      port: 0,
      render: () => {
        renders++;
        return Promise.resolve('page');
      },
    });
    try {
      for (const path of ['missing', '?query=1', 'favicon.ico'])
        expect((await get(server.url, { path })).status).toBe(404);
      for (const method of ['POST', 'HEAD', 'PUT', 'OPTIONS']) {
        const response = await get(server.url, { method });
        expect(response.status).toBe(405);
        expect(response.headers.allow).toBe('GET');
      }
      for (const host of [
        'evil.invalid',
        '127.0.0.1:1',
        'localhost',
        `${new URL(server.url).host}.evil.invalid`,
        '[::1]:1234',
      ]) {
        const response = await get(server.url, { host });
        expect(response.status).toBe(421);
        expect(response.headers['cache-control']).toBe('no-store');
      }
      expect(renders).toBe(0);
    } finally {
      await server.close();
    }
  });

  it('hides render errors and remains available for subsequent requests', async () => {
    const server = await startServer({ port: 0, render: () => Promise.reject(new Error('SYNTHETIC_SECRET')) });
    try {
      for (let i = 0; i < 2; i++) {
        const response = await get(server.url);
        expect(response.status).toBe(500);
        expect(response.body).not.toContain('SYNTHETIC_SECRET');
        expect(response.body).toBe('Unable to render dashboard.');
      }
    } finally {
      await server.close();
    }
  });

  it('refuses other runtime hosts and invalid ports', async () => {
    for (const host of ['0.0.0.0', 'localhost', '::1']) {
      const options = Object.assign({ port: 0, render: () => Promise.resolve('page') }, { host });
      // A JavaScript caller can bypass the narrower TypeScript host type.
      await expect(startServer(options as Parameters<typeof startServer>[0])).rejects.toThrow('127.0.0.1');
    }
    for (const port of [-1, 65536, 1.5, Number.NaN]) {
      await expect(startServer({ port, render: () => Promise.resolve('page') })).rejects.toThrow();
    }
  });

  it('rejects cleanly if the port is already in use', async () => {
    const occupied = createServer();
    await new Promise<void>((resolve) => {
      occupied.listen(0, '127.0.0.1', resolve);
    });
    try {
      const address = occupied.address();
      if (address === null || typeof address === 'string') throw new Error('Expected TCP address');
      await expect(startServer({ port: address.port, render: () => Promise.resolve('page') })).rejects.toThrow();
    } finally {
      await new Promise<void>((resolve, reject) => {
        occupied.close((error) => {
          if (error) reject(error);
          else resolve();
        });
      });
    }
  });
});
