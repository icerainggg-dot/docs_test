import test from 'node:test';
import assert from 'node:assert/strict';
import https from 'node:https';
import http from 'node:http';
import tls from 'node:tls';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { startServer } from './server-helpers.ts';

/** 시험용 자체 서명 인증서 (localhost) */
async function makeCert(): Promise<{ cert: Buffer; key: Buffer; dir: string }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'coedit-cert-'));
  const conf = path.join(dir, 'c.cnf');
  await writeFile(conf, '[req]\ndistinguished_name=dn\nx509_extensions=ext\nprompt=no\n[dn]\nCN=localhost\n[ext]\nsubjectAltName=DNS:localhost,IP:127.0.0.1\n');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-keyout', path.join(dir, 'k.pem'), '-out', path.join(dir, 'c.pem'), '-config', conf], { stdio: 'pipe' });
  return { cert: await readFile(path.join(dir, 'c.pem')), key: await readFile(path.join(dir, 'k.pem')), dir };
}

interface Reply {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}

function request(port: number, ca: Buffer, p: string, method = 'GET', body?: string): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = https.request(
      { host: '127.0.0.1', servername: 'localhost', port, path: p, method, ca, headers: body ? { 'content-type': 'application/json', origin: `https://127.0.0.1:${port}`, host: `127.0.0.1:${port}` } : {} },
      (res) => {
        let data = '';
        res.on('data', (c) => (data += c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: data }));
      },
    );
    req.on('error', reject);
    req.end(body);
  });
}

test('HTTPS: 인증서로 서비스하고, 보안 머리글·Secure 쿠키·wss·HTTP 넘김이 된다', async () => {
  const { cert, key, dir } = await makeCert();
  const t = await startServer({ tls: { cert, key }, httpRedirectPort: 0 });
  try {
    const me = await request(t.port, cert, '/api/auth/me');
    assert.equal(me.status, 401);
    assert.match(me.headers['strict-transport-security'] ?? '', /max-age=\d+/);
    assert.equal(me.headers['x-content-type-options'], 'nosniff');
    assert.match(String(me.headers['content-security-policy'] ?? ''), /frame-ancestors 'none'/);

    const signup = await request(t.port, cert, '/api/auth/signup', 'POST', JSON.stringify({ username: '20240051', name: '김', password: 'password1234' }));
    assert.equal(signup.status, 201);
    const cookie = String(signup.headers['set-cookie']?.[0] ?? '');
    assert.match(cookie, /; Secure/i, 'HTTPS 에서는 쿠키를 Secure 로');
    assert.match(cookie, /HttpOnly/i);

    // 인증서를 믿지 않으면 연결되지 않는다 (정말 TLS 로 서비스하는지).
    await assert.rejects(request(t.port, Buffer.from(''), '/api/auth/me'));

    // wss: TLS 위에서 WebSocket 업그레이드가 된다.
    const status = await new Promise<string>((resolve, reject) => {
      const sock = tls.connect({ host: '127.0.0.1', port: t.port, servername: 'localhost', ca: cert }, () => {
        sock.write(
          `GET /collab HTTP/1.1\r\nHost: 127.0.0.1:${t.port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\nOrigin: https://127.0.0.1:${t.port}\r\n\r\n`,
        );
      });
      sock.once('data', (d) => {
        resolve(d.toString().split('\r\n')[0] ?? '');
        sock.destroy();
      });
      sock.on('error', reject);
    });
    assert.match(status, /^HTTP\/1\.1 101/);

    // HTTP 로 오면 HTTPS 로 넘긴다.
    const redirect = await new Promise<http.IncomingMessage>((resolve, reject) =>
      http.get({ host: '127.0.0.1', port: t.srv.redirectPort!, path: '/#/d/abc?x=1', headers: { host: 'docs.example.go.kr' } }, resolve).on('error', reject),
    );
    assert.equal(redirect.statusCode, 301);
    assert.equal(redirect.headers.location, `https://docs.example.go.kr:${t.port}/#/d/abc?x=1`);
  } finally {
    await t.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('HTTP 로 서비스할 때는 HSTS 를 보내지 않고 쿠키도 Secure 가 아니다', async () => {
  const t = await startServer();
  try {
    const res = await fetch(`${t.origin}/api/auth/me`);
    assert.equal(res.headers.get('strict-transport-security'), null);
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    const s = await fetch(`${t.origin}/api/auth/signup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: t.origin },
      body: JSON.stringify({ username: '20240052', name: '이', password: 'password1234' }),
    });
    assert.doesNotMatch(s.headers.get('set-cookie') ?? '', /Secure/i);
  } finally {
    await t.close();
  }
});
