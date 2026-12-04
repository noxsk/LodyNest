import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { signEdDsaJwt } from '../../streams-gateway/src/jwt.ts';
import { createBlobEdgeHandler } from '../src/index.ts';

function request(
  port: number,
  options: {
    method?: string;
    path: string;
    headers?: Record<string, string>;
    body?: Buffer | string;
  }
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: options.path,
        method: options.method ?? 'GET',
        headers: options.headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks),
          })
        );
      }
    );
    req.on('error', reject);
    if (options.body) req.write(options.body);
    req.end();
  });
}

function buildMultipart(
  boundary: string,
  parts: Array<{ name: string; filename?: string; contentType?: string; data: Buffer | string }>
): Buffer {
  const chunks: Buffer[] = [];
  for (const part of parts) {
    chunks.push(Buffer.from(`--${boundary}\r\n`, 'utf8'));
    const disp = part.filename
      ? `Content-Disposition: form-data; name="${part.name}"; filename="${part.filename}"\r\n`
      : `Content-Disposition: form-data; name="${part.name}"\r\n`;
    chunks.push(Buffer.from(disp, 'utf8'));
    if (part.contentType) {
      chunks.push(Buffer.from(`Content-Type: ${part.contentType}\r\n`, 'utf8'));
    }
    chunks.push(Buffer.from('\r\n', 'utf8'));
    chunks.push(Buffer.isBuffer(part.data) ? part.data : Buffer.from(part.data, 'utf8'));
    chunks.push(Buffer.from('\r\n', 'utf8'));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`, 'utf8'));
  return Buffer.concat(chunks);
}

test('blob-edge handles avatars, session images, single-shot & multipart files, Range preview, and E2EE encrypted chunks', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lodynest-blob-'));
  const pair = crypto.generateKeyPairSync('ed25519');
  const privPem = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const pubPem = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();

  const handler = createBlobEdgeHandler({
    blobsDir: tmpDir,
    jwtPublicKeyPem: pubPem,
    verifySessionToken: ({ token, workspaceId }) => ({
      allowed: token === 'valid-session-token' && workspaceId === 'ws1',
      userId: 'u1',
      scope: 'ordinary',
    }),
  });
  const server = http.createServer((req, res) => {
    void handler(req, res);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const port = (server.address() as { port: number }).port;

  const ordinaryAuth = { Authorization: 'Bearer valid-session-token' };
  const e2eeAttachToken = signEdDsaJwt(
    { kind: 'attachment', sub: 'u1', workspaceId: 'ws1', scope: 'e2ee' },
    privPem,
    { expiresInSeconds: 300 }
  ).token;

  try {
    // 1. Avatar upload (auth) & download (public, no auth!)
    const boundary = '----LodyNestBoundary123';
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02]);
    const avatarBody = buildMultipart(boundary, [
      { name: 'kind', data: 'user' },
      { name: 'file', filename: 'me.png', contentType: 'image/png', data: pngBytes },
    ]);
    const avUp = await request(port, {
      method: 'POST',
      path: '/api/workspaces/ws1/avatars/upload',
      headers: { ...ordinaryAuth, 'Content-Type': `multipart/form-data; boundary=${boundary}` },
      body: avatarBody,
    });
    assert.equal(avUp.status, 200);
    const { avatar } = JSON.parse(avUp.body.toString());
    assert.ok(avatar.avatarId);

    const avDown = await request(port, { path: `/api/avatars/${avatar.avatarId}` });
    assert.equal(avDown.status, 200);
    assert.deepEqual(avDown.body, pngBytes);

    // 2. Session image upload & download + thumbnail
    const imgBody = buildMultipart(boundary, [
      { name: 'sessionId', data: 'sess_1' },
      { name: 'file', filename: 'shot.png', contentType: 'image/png', data: pngBytes },
    ]);
    const imgUp = await request(port, {
      method: 'POST',
      path: '/api/workspaces/ws1/session-images/upload',
      headers: { ...ordinaryAuth, 'Content-Type': `multipart/form-data; boundary=${boundary}` },
      body: imgBody,
    });
    assert.equal(imgUp.status, 200);
    const { image } = JSON.parse(imgUp.body.toString());
    assert.equal(image.type, 'image');
    assert.equal(image.transport, 'r2');

    const imgDown = await request(port, {
      path: `/api/workspaces/ws1/session-images/sess_1/${image.imageId}/thumbnail?width=256`,
      headers: ordinaryAuth,
    });
    assert.equal(imgDown.status, 200);
    assert.deepEqual(imgDown.body, pngBytes);

    // 3. Single-shot file upload (with SHA-256 verification) & Range preview
    const textContent = Buffer.from('0123456789abcdefghijklmnopqrstuvwxyz', 'utf8');
    const textSha = crypto.createHash('sha256').update(textContent).digest('hex');
    const fileUp = await request(port, {
      method: 'POST',
      path: '/api/workspaces/ws1/session-files/upload',
      headers: {
        ...ordinaryAuth,
        'Content-Type': 'application/octet-stream',
        'x-session-id': 'sess_1',
        'x-file-name': encodeURIComponent('notes.txt'),
        'x-file-mime-type': 'text/plain',
        'x-file-sha256': textSha,
        'x-file-size-bytes': String(textContent.length),
        'x-file-text-preview': 'true',
      },
      body: textContent,
    });
    assert.equal(fileUp.status, 200);
    const { file } = JSON.parse(fileUp.body.toString());
    assert.equal(file.type, 'file');
    assert.equal(file.transport, 'r2');
    assert.equal(file.sha256, textSha);
    assert.equal(typeof file.uploadedAt, 'number');

    const preview = await request(port, {
      path: `/api/workspaces/ws1/session-files/sess_1/${file.fileId}/preview`,
      headers: { ...ordinaryAuth, Range: 'bytes=0-9' },
    });
    assert.equal(preview.status, 206);
    assert.equal(preview.body.toString('utf8'), '0123456789');

    // 4. Multipart upload (create -> 2 parts -> complete -> download)
    const part1 = Buffer.from('FIRST-PART-');
    const part2 = Buffer.from('SECOND-PART');
    const full = Buffer.concat([part1, part2]);
    const fullSha = crypto.createHash('sha256').update(full).digest('hex');

    const mpCreate = await request(port, {
      method: 'POST',
      path: '/api/workspaces/ws1/session-files/multipart/create',
      headers: {
        ...ordinaryAuth,
        'x-session-id': 'sess_1',
        'x-file-name': encodeURIComponent('big.bin'),
        'x-file-mime-type': 'application/octet-stream',
        'x-file-sha256': fullSha,
        'x-file-size-bytes': String(full.length),
        'x-file-text-preview': 'false',
      },
    });
    assert.equal(mpCreate.status, 200);
    const { uploadId, fileId } = JSON.parse(mpCreate.body.toString());

    const r1 = await request(port, {
      method: 'PUT',
      path: `/api/workspaces/ws1/session-files/multipart/${uploadId}/part/1`,
      headers: ordinaryAuth,
      body: part1,
    });
    const r2 = await request(port, {
      method: 'PUT',
      path: `/api/workspaces/ws1/session-files/multipart/${uploadId}/part/2`,
      headers: ordinaryAuth,
      body: part2,
    });
    const p1 = JSON.parse(r1.body.toString());
    const p2 = JSON.parse(r2.body.toString());

    const mpDone = await request(port, {
      method: 'POST',
      path: `/api/workspaces/ws1/session-files/multipart/${uploadId}/complete`,
      headers: { ...ordinaryAuth, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        parts: [
          { partNumber: 1, etag: p1.etag },
          { partNumber: 2, etag: p2.etag },
        ],
      }),
    });
    assert.equal(mpDone.status, 200);
    assert.equal(JSON.parse(mpDone.body.toString()).file.fileId, fileId);

    const mpDown = await request(port, {
      path: `/api/workspaces/ws1/session-files/sess_1/${fileId}`,
      headers: ordinaryAuth,
    });
    assert.equal(mpDown.status, 200);
    assert.deepEqual(mpDown.body, full);

    // 5. E2EE encrypted attachment rejects ordinary session token, accepts e2ee attachment JWT
    const cipherChunk = crypto.randomBytes(64);
    const encDenied = await request(port, {
      method: 'POST',
      path: '/api/workspaces/ws1/session-encrypted-files/upload',
      headers: {
        ...ordinaryAuth,
        'x-session-id': 'sess_1',
        'x-file-name': 'attachment.bin',
        'x-file-mime-type': 'application/octet-stream',
        'x-file-sha256': crypto.createHash('sha256').update(cipherChunk).digest('hex'),
        'x-file-size-bytes': String(cipherChunk.length),
        'x-file-text-preview': 'false',
      },
      body: cipherChunk,
    });
    assert.equal(encDenied.status, 401);

    const encOk = await request(port, {
      method: 'POST',
      path: '/api/workspaces/ws1/session-encrypted-files/upload',
      headers: {
        Authorization: `Bearer ${e2eeAttachToken}`,
        'x-session-id': 'sess_1',
        'x-file-name': 'attachment.bin',
        'x-file-mime-type': 'application/octet-stream',
        'x-file-sha256': crypto.createHash('sha256').update(cipherChunk).digest('hex'),
        'x-file-size-bytes': String(cipherChunk.length),
        'x-file-text-preview': 'false',
      },
      body: cipherChunk,
    });
    assert.equal(encOk.status, 200);
    const encFile = JSON.parse(encOk.body.toString()).file;

    const encDown = await request(port, {
      path: `/api/workspaces/ws1/session-encrypted-files/sess_1/${encFile.fileId}`,
      headers: { Authorization: `Bearer ${e2eeAttachToken}` },
    });
    assert.equal(encDown.status, 200);
    assert.deepEqual(encDown.body, cipherChunk);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
