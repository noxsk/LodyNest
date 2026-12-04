import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { verifyEdDsaJwt } from '../../streams-gateway/src/jwt.ts';
import { parseMultipartFormData } from './multipart.ts';

const SAFE_SEGMENT = /^[A-Za-z0-9_-]{1,128}$/;
const ALLOWED_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const MAX_AVATAR_BYTES = 1 * 1024 * 1024;
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_SINGLE_FILE_BYTES = 20 * 1024 * 1024;
const MAX_TOTAL_FILE_BYTES = 100 * 1024 * 1024;
const MAX_PART_BYTES = 20 * 1024 * 1024;

export interface BlobAuthResult {
  allowed: boolean;
  userId?: string;
  scope?: 'ordinary' | 'e2ee';
}

export interface BlobEdgeHandlerOptions {
  /** Root directory for local blob persistence (e.g. `~/.lodynest/server/data/blobs`). */
  blobsDir: string;
  /** Ed25519 public key PEM used to verify attachment JWTs locally. */
  jwtPublicKeyPem: string;
  /**
   * Optional verifier for Better Auth session tokens / CLI API keys on ordinary
   * workspace attachment routes. If omitted, Ed25519 `attachment` JWTs are accepted.
   */
  verifySessionToken?: (input: {
    token: string;
    workspaceId: string;
  }) => Promise<BlobAuthResult> | BlobAuthResult;
  /** Optional handler for `POST /api/e2ee/machine-pairing/claim` ingress. */
  onMachinePairingClaim?: (
    req: http.IncomingMessage,
    res: http.ServerResponse
  ) => Promise<void> | void;
}

interface MultipartUploadMeta {
  uploadId: string;
  fileId: string;
  workspaceId: string;
  sessionId: string;
  fileName: string;
  mimeType: string;
  sha256: string;
  sizeBytes: number;
  textPreview: boolean;
  createdAt: number;
}

interface StoredBlobMeta {
  contentType: string;
  fileName?: string;
  sizeBytes: number;
  sha256?: string;
  textPreview?: boolean;
  uploadedAt: number;
}

function isSafeSegment(value: string): boolean {
  return SAFE_SEGMENT.test(value);
}

function writeJson(res: http.ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

function readBody(req: http.IncomingMessage, maxBytes: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        req.destroy();
        reject(new Error(`Body exceeds limit (${maxBytes} bytes)`));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function extractBearer(req: http.IncomingMessage): string | null {
  const header = req.headers.authorization;
  if (typeof header === 'string' && header.toLowerCase().startsWith('bearer ')) {
    const token = header.slice(7).trim();
    return token || null;
  }
  return null;
}

function sha256Hex(bytes: Buffer): string {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function readUploadMetadataHeaders(req: http.IncomingMessage): {
  sessionId: string;
  fileName: string;
  mimeType: string;
  sha256: string;
  sizeBytes: number;
  textPreview: boolean;
} {
  const sessionId = String(req.headers['x-session-id'] ?? '').trim();
  const rawName = String(req.headers['x-file-name'] ?? '').trim();
  const mimeType = String(req.headers['x-file-mime-type'] ?? 'application/octet-stream').trim();
  const sha256 = String(req.headers['x-file-sha256'] ?? '')
    .trim()
    .toLowerCase();
  const sizeBytes = Number(req.headers['x-file-size-bytes'] ?? '0');
  const textPreview = String(req.headers['x-file-text-preview'] ?? 'false').trim() === 'true';

  if (!isSafeSegment(sessionId)) {
    throw new Error('Invalid or missing x-session-id header');
  }
  let fileName: string;
  try {
    fileName = decodeURIComponent(rawName || 'attachment.bin');
  } catch {
    fileName = rawName || 'attachment.bin';
  }
  if (!Number.isInteger(sizeBytes) || sizeBytes < 0 || sizeBytes > MAX_TOTAL_FILE_BYTES) {
    throw new Error('Invalid x-file-size-bytes header');
  }
  return { sessionId, fileName, mimeType, sha256, sizeBytes, textPreview };
}

/**
 * Disk-backed Blob & Edge API handler matching upstream Lody attachment,
 * avatar, multipart upload, range preview, and E2EE encrypted chunk contracts.
 */
export function createBlobEdgeHandler(
  options: BlobEdgeHandlerOptions
): (req: http.IncomingMessage, res: http.ServerResponse) => Promise<void> {
  const rootDir = path.resolve(options.blobsDir);
  fs.mkdirSync(rootDir, { recursive: true, mode: 0o700 });

  async function authorize(
    req: http.IncomingMessage,
    workspaceId: string,
    requireE2eeAttachmentJwt: boolean
  ): Promise<BlobAuthResult> {
    const token = extractBearer(req);
    if (!token) return { allowed: false };

    // Try local zero-RTT Ed25519 attachment JWT verification first
    try {
      const claims = verifyEdDsaJwt(token, options.jwtPublicKeyPem, { expectedKind: 'attachment' });
      if (claims.workspaceId !== workspaceId) {
        return { allowed: false };
      }
      if (requireE2eeAttachmentJwt && claims.scope !== 'e2ee') {
        return { allowed: false };
      }
      return { allowed: true, userId: claims.sub, scope: claims.scope };
    } catch {
      if (requireE2eeAttachmentJwt) {
        return { allowed: false };
      }
    }

    if (options.verifySessionToken) {
      return await options.verifySessionToken({ token, workspaceId });
    }
    return { allowed: false };
  }

  function writeBlobWithMeta(blobPath: string, data: Buffer, meta: StoredBlobMeta): void {
    fs.mkdirSync(path.dirname(blobPath), { recursive: true, mode: 0o700 });
    fs.writeFileSync(blobPath, data, { mode: 0o600 });
    fs.writeFileSync(`${blobPath}.meta.json`, JSON.stringify(meta), {
      encoding: 'utf8',
      mode: 0o600,
    });
  }

  function readBlobWithMeta(blobPath: string): { data: Buffer; meta: StoredBlobMeta } | null {
    if (!fs.existsSync(blobPath) || !fs.existsSync(`${blobPath}.meta.json`)) {
      return null;
    }
    const data = fs.readFileSync(blobPath);
    const meta = JSON.parse(fs.readFileSync(`${blobPath}.meta.json`, 'utf8')) as StoredBlobMeta;
    return { data, meta };
  }

  return async function handleBlobEdgeRequest(req, res) {
    const method = (req.method ?? 'GET').toUpperCase();
    const url = new URL(req.url ?? '/', 'https://localhost');
    const pathname = url.pathname;

    // 1. E2EE machine pairing claim ingress
    if (pathname === '/api/e2ee/machine-pairing/claim' && method === 'POST') {
      if (options.onMachinePairingClaim) {
        await options.onMachinePairingClaim(req, res);
      } else {
        writeJson(res, 501, { error: 'e2ee_machine_pairing_not_configured' });
      }
      return;
    }

    // 2. Public avatar download: GET /api/avatars/:avatarId
    const avatarGetMatch = pathname.match(/^\/api\/avatars\/([^/]+)$/);
    if (avatarGetMatch && method === 'GET') {
      const avatarId = decodeURIComponent(avatarGetMatch[1]!);
      if (!isSafeSegment(avatarId)) {
        writeJson(res, 400, { error: 'invalid_avatar_id' });
        return;
      }
      const found = readBlobWithMeta(path.join(rootDir, 'avatars', avatarId));
      if (!found) {
        writeJson(res, 404, { error: 'not_found' });
        return;
      }
      res.writeHead(200, {
        'Content-Type': found.meta.contentType,
        'Content-Length': found.data.length,
        'Cache-Control': 'public, max-age=31536000, immutable',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(found.data);
      return;
    }

    // 3. Workspace-scoped routes: /api/workspaces/:wsId/<rest>
    const wsMatch = pathname.match(/^\/api\/workspaces\/([^/]+)\/(.+)$/);
    if (!wsMatch) {
      writeJson(res, 404, { error: 'not_found' });
      return;
    }
    const workspaceId = decodeURIComponent(wsMatch[1]!);
    const rest = wsMatch[2]!;
    if (!isSafeSegment(workspaceId)) {
      writeJson(res, 400, { error: 'invalid_workspace_id' });
      return;
    }

    const isEncryptedRoute =
      rest.startsWith('session-encrypted-files/') || rest.startsWith('session-encrypted-images/');
    const auth = await authorize(req, workspaceId, isEncryptedRoute);
    if (!auth.allowed) {
      writeJson(res, 401, { error: 'unauthorized' });
      return;
    }

    // 3a. Avatar upload: POST /api/workspaces/:wsId/avatars/upload
    if (rest === 'avatars/upload' && method === 'POST') {
      const ct = String(req.headers['content-type'] ?? '');
      const body = await readBody(req, MAX_AVATAR_BYTES + 64 * 1024);
      const parts = parseMultipartFormData(ct, body);
      const filePart = parts.find((p) => p.name === 'file');
      if (!filePart || filePart.data.length === 0 || filePart.data.length > MAX_AVATAR_BYTES) {
        writeJson(res, 400, { error: 'invalid_avatar_file' });
        return;
      }
      const mimeType = filePart.contentType || 'image/png';
      if (!ALLOWED_IMAGE_MIMES.has(mimeType)) {
        writeJson(res, 400, { error: 'unsupported_image_mime' });
        return;
      }
      const avatarId = `av_${crypto.randomBytes(12).toString('hex')}`;
      writeBlobWithMeta(path.join(rootDir, 'avatars', avatarId), filePart.data, {
        contentType: mimeType,
        fileName: filePart.filename,
        sizeBytes: filePart.data.length,
        uploadedAt: Date.now(),
      });
      writeJson(res, 200, { avatar: { avatarId } });
      return;
    }

    // 3b. Session image upload: POST /api/workspaces/:wsId/session-images/upload
    if (rest === 'session-images/upload' && method === 'POST') {
      const ct = String(req.headers['content-type'] ?? '');
      const body = await readBody(req, MAX_IMAGE_BYTES + 128 * 1024);
      const parts = parseMultipartFormData(ct, body);
      const sessionId = parts.find((p) => p.name === 'sessionId')?.data.toString('utf8').trim() ?? '';
      const filePart = parts.find((p) => p.name === 'file');
      if (!isSafeSegment(sessionId) || !filePart || filePart.data.length === 0) {
        writeJson(res, 400, { error: 'invalid_image_upload' });
        return;
      }
      const mimeType = filePart.contentType || 'image/png';
      if (!ALLOWED_IMAGE_MIMES.has(mimeType)) {
        writeJson(res, 400, { error: 'unsupported_image_mime' });
        return;
      }
      const imageId = `img_${crypto.randomBytes(12).toString('hex')}`;
      const fileName = filePart.filename || `${imageId}.png`;
      writeBlobWithMeta(
        path.join(rootDir, 'session-images', workspaceId, sessionId, imageId),
        filePart.data,
        {
          contentType: mimeType,
          fileName,
          sizeBytes: filePart.data.length,
          uploadedAt: Date.now(),
        }
      );
      writeJson(res, 200, {
        image: {
          type: 'image',
          imageId,
          transport: 'r2',
          mimeType,
          fileName,
          sizeBytes: filePart.data.length,
        },
      });
      return;
    }

    // 3c. Session image download & thumbnail: GET /session-images/:sessionId/:imageId[/thumbnail]
    const imgGetMatch = rest.match(/^session-images\/([^/]+)\/([^/]+)(?:\/(thumbnail))?$/);
    if (imgGetMatch && method === 'GET') {
      const sessionId = decodeURIComponent(imgGetMatch[1]!);
      const imageId = decodeURIComponent(imgGetMatch[2]!);
      if (!isSafeSegment(sessionId) || !isSafeSegment(imageId)) {
        writeJson(res, 400, { error: 'invalid_path' });
        return;
      }
      const found = readBlobWithMeta(
        path.join(rootDir, 'session-images', workspaceId, sessionId, imageId)
      );
      if (!found) {
        writeJson(res, 404, { error: 'not_found' });
        return;
      }
      res.writeHead(200, {
        'Content-Type': found.meta.contentType,
        'Content-Length': found.data.length,
        'Cache-Control': 'private, max-age=31536000, immutable',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(found.data);
      return;
    }

    // 3d. Single-shot session file upload & encrypted attachment upload
    if (
      (rest === 'session-files/upload' ||
        rest === 'session-encrypted-files/upload' ||
        rest === 'session-encrypted-images/upload') &&
      method === 'POST'
    ) {
      let meta;
      try {
        meta = readUploadMetadataHeaders(req);
      } catch (err) {
        writeJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
        return;
      }
      const body = await readBody(req, MAX_SINGLE_FILE_BYTES);
      const actualSha = sha256Hex(body);
      if (meta.sha256 && meta.sha256 !== actualSha) {
        writeJson(res, 400, { error: 'sha256_mismatch' });
        return;
      }
      const category = rest.split('/')[0]!;
      const fileId = `f_${crypto.randomBytes(12).toString('hex')}`;
      const uploadedAt = Date.now();
      writeBlobWithMeta(path.join(rootDir, category, workspaceId, meta.sessionId, fileId), body, {
        contentType: meta.mimeType,
        fileName: meta.fileName,
        sizeBytes: body.length,
        sha256: actualSha,
        textPreview: isEncryptedRoute ? false : meta.textPreview,
        uploadedAt,
      });
      writeJson(res, 200, {
        file: {
          type: 'file',
          fileId,
          fileName: meta.fileName,
          mimeType: meta.mimeType,
          sizeBytes: body.length,
          sha256: actualSha,
          textPreview: isEncryptedRoute ? false : meta.textPreview,
          transport: 'r2',
          uploadedAt,
        },
      });
      return;
    }

    // 3e. Multipart session file upload: create / part / complete / abort
    if (rest === 'session-files/multipart/create' && method === 'POST') {
      let meta;
      try {
        meta = readUploadMetadataHeaders(req);
      } catch (err) {
        writeJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
        return;
      }
      const uploadId = `mp_${crypto.randomBytes(12).toString('hex')}`;
      const fileId = `f_${crypto.randomBytes(12).toString('hex')}`;
      const mpDir = path.join(rootDir, 'multipart', workspaceId, uploadId);
      fs.mkdirSync(mpDir, { recursive: true, mode: 0o700 });
      const uploadMeta: MultipartUploadMeta = {
        uploadId,
        fileId,
        workspaceId,
        ...meta,
        createdAt: Date.now(),
      };
      fs.writeFileSync(path.join(mpDir, 'meta.json'), JSON.stringify(uploadMeta), {
        encoding: 'utf8',
        mode: 0o600,
      });
      writeJson(res, 200, { success: true, uploadId, fileId });
      return;
    }

    const mpPartMatch = rest.match(/^session-files\/multipart\/([^/]+)\/part\/(\d+)$/);
    if (mpPartMatch && method === 'PUT') {
      const uploadId = decodeURIComponent(mpPartMatch[1]!);
      const partNumber = Number(mpPartMatch[2]!);
      if (!isSafeSegment(uploadId) || !Number.isInteger(partNumber) || partNumber < 1 || partNumber > 100) {
        writeJson(res, 400, { error: 'invalid_multipart_part' });
        return;
      }
      const mpDir = path.join(rootDir, 'multipart', workspaceId, uploadId);
      if (!fs.existsSync(path.join(mpDir, 'meta.json'))) {
        writeJson(res, 404, { error: 'upload_not_found' });
        return;
      }
      const body = await readBody(req, MAX_PART_BYTES);
      const etag = sha256Hex(body).slice(0, 32);
      fs.writeFileSync(path.join(mpDir, `part-${String(partNumber).padStart(4, '0')}.bin`), body, {
        mode: 0o600,
      });
      writeJson(res, 200, { success: true, partNumber, etag });
      return;
    }

    const mpCompleteMatch = rest.match(/^session-files\/multipart\/([^/]+)\/complete$/);
    if (mpCompleteMatch && method === 'POST') {
      const uploadId = decodeURIComponent(mpCompleteMatch[1]!);
      if (!isSafeSegment(uploadId)) {
        writeJson(res, 400, { error: 'invalid_upload_id' });
        return;
      }
      const mpDir = path.join(rootDir, 'multipart', workspaceId, uploadId);
      const metaPath = path.join(mpDir, 'meta.json');
      if (!fs.existsSync(metaPath)) {
        writeJson(res, 404, { error: 'upload_not_found' });
        return;
      }
      const uploadMeta = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as MultipartUploadMeta;
      const rawBody = await readBody(req, 256 * 1024);
      const parsed = JSON.parse(rawBody.toString('utf8')) as {
        parts?: Array<{ partNumber: number; etag: string }>;
      };
      const partsList = [...(parsed.parts ?? [])].sort((a, b) => a.partNumber - b.partNumber);
      if (partsList.length === 0) {
        writeJson(res, 400, { error: 'empty_parts_list' });
        return;
      }
      const assembledChunks: Buffer[] = [];
      for (const p of partsList) {
        const partFile = path.join(mpDir, `part-${String(p.partNumber).padStart(4, '0')}.bin`);
        if (!fs.existsSync(partFile)) {
          writeJson(res, 400, { error: `missing_part_${p.partNumber}` });
          return;
        }
        const chunk = fs.readFileSync(partFile);
        const actualEtag = sha256Hex(chunk).slice(0, 32);
        if (p.etag && p.etag !== actualEtag) {
          writeJson(res, 400, { error: `etag_mismatch_part_${p.partNumber}` });
          return;
        }
        assembledChunks.push(chunk);
      }
      const fullBytes = Buffer.concat(assembledChunks);
      const actualSha = sha256Hex(fullBytes);
      if (uploadMeta.sha256 && uploadMeta.sha256 !== actualSha) {
        writeJson(res, 400, { error: 'sha256_mismatch' });
        return;
      }
      const uploadedAt = Date.now();
      writeBlobWithMeta(
        path.join(rootDir, 'session-files', workspaceId, uploadMeta.sessionId, uploadMeta.fileId),
        fullBytes,
        {
          contentType: uploadMeta.mimeType,
          fileName: uploadMeta.fileName,
          sizeBytes: fullBytes.length,
          sha256: actualSha,
          textPreview: uploadMeta.textPreview,
          uploadedAt,
        }
      );
      fs.rmSync(mpDir, { recursive: true, force: true });
      writeJson(res, 200, {
        file: {
          type: 'file',
          fileId: uploadMeta.fileId,
          fileName: uploadMeta.fileName,
          mimeType: uploadMeta.mimeType,
          sizeBytes: fullBytes.length,
          sha256: actualSha,
          textPreview: uploadMeta.textPreview,
          transport: 'r2',
          uploadedAt,
        },
      });
      return;
    }

    const mpAbortMatch = rest.match(/^session-files\/multipart\/([^/]+)$/);
    if (mpAbortMatch && method === 'DELETE') {
      const uploadId = decodeURIComponent(mpAbortMatch[1]!);
      if (!isSafeSegment(uploadId)) {
        writeJson(res, 400, { error: 'invalid_upload_id' });
        return;
      }
      fs.rmSync(path.join(rootDir, 'multipart', workspaceId, uploadId), {
        recursive: true,
        force: true,
      });
      res.writeHead(204);
      res.end();
      return;
    }

    // 3f. Session file / encrypted chunk download & text preview
    const fileGetMatch = rest.match(
      /^(session-files|session-encrypted-files|session-encrypted-images)\/([^/]+)\/([^/]+)(?:\/(preview))?$/
    );
    if (fileGetMatch && method === 'GET') {
      const category = fileGetMatch[1]!;
      const sessionId = decodeURIComponent(fileGetMatch[2]!);
      const fileId = decodeURIComponent(fileGetMatch[3]!);
      const isPreview = fileGetMatch[4] === 'preview';
      if (!isSafeSegment(sessionId) || !isSafeSegment(fileId)) {
        writeJson(res, 400, { error: 'invalid_path' });
        return;
      }
      const found = readBlobWithMeta(path.join(rootDir, category, workspaceId, sessionId, fileId));
      if (!found) {
        writeJson(res, 404, { error: 'not_found' });
        return;
      }

      if (isPreview && !isEncryptedRoute) {
        const rangeHeader = req.headers.range;
        let start = 0;
        let end = Math.min(found.data.length - 1, 64 * 1024 - 1);
        let partial = false;
        if (typeof rangeHeader === 'string') {
          const m = rangeHeader.match(/^bytes=(\d+)-(\d*)$/);
          if (m) {
            start = Number(m[1]!);
            end = m[2] ? Math.min(Number(m[2]), found.data.length - 1) : found.data.length - 1;
            partial = true;
          }
        }
        const slice =
          found.data.length === 0 ? Buffer.alloc(0) : found.data.subarray(start, end + 1);
        const headers: http.OutgoingHttpHeaders = {
          'Content-Type': 'text/plain; charset=utf-8',
          'Content-Length': slice.length,
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        };
        if (partial && found.data.length > 0) {
          headers['Content-Range'] = `bytes ${start}-${end}/${found.data.length}`;
        }
        res.writeHead(partial ? 206 : 200, headers);
        res.end(slice);
        return;
      }

      res.writeHead(200, {
        'Content-Type': found.meta.contentType,
        'Content-Length': found.data.length,
        'Cache-Control': 'private, max-age=31536000, immutable',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(found.data);
      return;
    }

    writeJson(res, 404, { error: 'not_found' });
  };
}
