import crypto from 'node:crypto';
import http from 'node:http';
import { verifyEdDsaJwt, JwtVerificationError, type LodyNestJwtPayload } from './jwt.ts';
import {
  decodeStreamOffset,
  encodeStreamOffset,
  SqliteDurableStreamsEngine,
  StreamConflictError,
  StreamNotFoundError,
} from './sqlite-engine.ts';

const SPACE_ID_PATTERN = /^[A-Za-z0-9-][A-Za-z0-9_-]{0,127}$/;
const MAX_STREAM_BODY_BYTES = 20 * 1024 * 1024;
const DEFAULT_LONG_POLL_TIMEOUT_MS = 25_000;

export interface E2eeStreamAdmissionHook {
  admitUpdate?(input: {
    claims: LodyNestJwtPayload;
    bucketId: string;
    streamId: string;
    body: Buffer;
  }): Promise<void> | void;
  admitSnapshot?(input: {
    claims: LodyNestJwtPayload;
    bucketId: string;
    streamId: string;
    snapshotOffset: number;
    body: Buffer;
  }): Promise<void> | void;
}

export interface StreamsHttpHandlerOptions {
  engine: SqliteDurableStreamsEngine;
  jwtPublicKeyPem: string;
  admissionHook?: E2eeStreamAdmissionHook;
  defaultLongPollTimeoutMs?: number;
}

function encodeMultipartMixed(
  parts: ReadonlyArray<{ contentType: string; body: Buffer }>
): { contentType: string; body: Buffer } {
  const boundary = `lodynest-ds-${crypto.randomBytes(12).toString('hex')}`;
  const chunks: Buffer[] = [];
  for (const part of parts) {
    chunks.push(
      Buffer.from(`--${boundary}\r\nContent-Type: ${part.contentType}\r\n\r\n`, 'utf8'),
      part.body,
      Buffer.from('\r\n', 'utf8')
    );
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`, 'utf8'));
  return {
    contentType: `multipart/mixed; boundary="${boundary}"`,
    body: Buffer.concat(chunks),
  };
}

function writeJson(res: http.ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(text),
    'Cache-Control': 'no-store',
  });
  res.end(text);
}

function readBody(req: http.IncomingMessage, maxBytes: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        req.destroy();
        reject(new Error('Stream request payload exceeds maximum size'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

/**
 * Enforces Lody's `{workspaceId}:{localStreamId}` UserSpace prefix contract
 * (`Lody/.agents/docs/loro-streams-user-space.md`).
 */
export function parseWorkspaceStreamId(streamId: string): {
  workspaceId: string;
  localStreamId: string;
} | null {
  if (!streamId || Buffer.byteLength(streamId, 'utf8') > 512) return null;
  if (streamId.includes('/') || streamId.includes('\0') || streamId.includes('..')) return null;
  const colonIdx = streamId.indexOf(':');
  if (colonIdx <= 0 || colonIdx === streamId.length - 1) return null;
  const workspaceId = streamId.slice(0, colonIdx);
  const localStreamId = streamId.slice(colonIdx + 1);
  if (!SPACE_ID_PATTERN.test(workspaceId)) return null;
  return { workspaceId, localStreamId };
}

function isRpcLocalStream(localStreamId: string): boolean {
  return localStreamId.startsWith('rpc:') || localStreamId.startsWith('e2ee-rpc:');
}

function extractBearerToken(req: http.IncomingMessage, url: URL): string | null {
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.toLowerCase().startsWith('bearer ')) {
    const token = authHeader.slice(7).trim();
    if (token) return token;
  }
  const queryToken = url.searchParams.get('token')?.trim();
  return queryToken || null;
}

/**
 * Creates an HTTP request handler for `/ds/:bucketId/:streamId[...]` that enforces
 * Ed25519 JWT authentication, `{workspaceId}:` prefix isolation, `rpcOnly` scoping,
 * optional E2EE admission hooks, and Durable Streams / Presence semantics.
 */
export function createStreamsHttpHandler(
  options: StreamsHttpHandlerOptions
): (req: http.IncomingMessage, res: http.ServerResponse) => Promise<void> {
  const { engine, jwtPublicKeyPem, admissionHook } = options;
  const defaultLongPollMs = options.defaultLongPollTimeoutMs ?? DEFAULT_LONG_POLL_TIMEOUT_MS;

  return async function handleStreamsRequest(req, res) {
    const method = (req.method ?? 'GET').toUpperCase();
    const url = new URL(req.url ?? '/', 'https://localhost');

    // Parse `/ds/<bucketId>/<streamId>[/<subroute>[/<arg>]]`
    const rawSegments = url.pathname.split('/').filter(Boolean);
    if (rawSegments.length < 3 || rawSegments[0] !== 'ds') {
      writeJson(res, 404, { error: 'invalid_stream_path' });
      return;
    }
    let bucketId: string;
    let streamId: string;
    try {
      bucketId = decodeURIComponent(rawSegments[1]!);
      streamId = decodeURIComponent(rawSegments[2]!);
    } catch {
      writeJson(res, 400, { error: 'invalid_url_encoding' });
      return;
    }

    const parsedStream = parseWorkspaceStreamId(streamId);
    if (!parsedStream) {
      writeJson(res, 400, { error: 'invalid_workspace_stream_id' });
      return;
    }

    // 1. Authenticate Ed25519 JWT
    const rawToken = extractBearerToken(req, url);
    if (!rawToken) {
      writeJson(res, 401, { error: 'missing_streams_token' });
      return;
    }

    let claims: LodyNestJwtPayload;
    try {
      claims = verifyEdDsaJwt(rawToken, jwtPublicKeyPem, { expectedKind: 'streams' });
    } catch (err) {
      const code = err instanceof JwtVerificationError ? err.code : 'unauthorized';
      writeJson(res, 401, { error: code, message: err instanceof Error ? err.message : String(err) });
      return;
    }

    // 2. Enforce strict `{workspaceId}:` isolation & rpcOnly scope
    if (claims.workspaceId !== parsedStream.workspaceId) {
      writeJson(res, 403, { error: 'workspace_scope_mismatch' });
      return;
    }
    if (claims.rpcOnly && !isRpcLocalStream(parsedStream.localStreamId)) {
      writeJson(res, 403, { error: 'rpc_only_token_scope_violation' });
      return;
    }

    // 3. Ephemeral presence channel (`?ephemeral=presence` or compatibility alias `?awareness=presence`)
    const ephemeralChannel =
      url.searchParams.get('ephemeral')?.trim() || url.searchParams.get('awareness')?.trim();
    if (ephemeralChannel) {
      await handleEphemeral(req, res, url, bucketId, streamId, ephemeralChannel);
      return;
    }

    const subroute = rawSegments[3];
    const subarg = rawSegments[4];

    // 4. `/record-boundary?offset=<20-digit>` (E2EE snapshot admission contract)
    if (subroute === 'record-boundary' && rawSegments.length === 4) {
      if (method !== 'GET') {
        writeJson(res, 405, { error: 'method_not_allowed' });
        return;
      }
      const offsetStr = url.searchParams.get('offset');
      if (offsetStr === null || !/^\d{20}$/.test(offsetStr) || !Number.isSafeInteger(Number(offsetStr))) {
        writeJson(res, 400, { error: 'invalid_offset' });
        return;
      }
      try {
        const result = engine.recordBoundary(bucketId, streamId, Number(offsetStr));
        writeJson(res, 200, result);
      } catch (err) {
        if (err instanceof StreamNotFoundError) {
          writeJson(res, 404, { error: 'stream_not_found' });
        } else {
          writeJson(res, 500, { error: 'internal_error' });
        }
      }
      return;
    }

    // 5. `/snapshot` and `/snapshot/:offset`
    if (subroute === 'snapshot') {
      if (method === 'GET' && !subarg) {
        const latest = engine.getLatestSnapshotOffset(bucketId, streamId);
        if (latest === null) {
          writeJson(res, 404, { error: 'snapshot_not_found' });
          return;
        }
        const padded = encodeStreamOffset(latest);
        res.writeHead(307, {
          Location: `/ds/${encodeURIComponent(bucketId)}/${encodeURIComponent(streamId)}/snapshot/${padded}`,
          'Stream-Snapshot-Offset': padded,
        });
        res.end();
        return;
      }
      if (subarg && /^\d{1,20}$/.test(subarg)) {
        const snapOffset = decodeStreamOffset(subarg);
        if (method === 'GET' || method === 'HEAD') {
          const snap = engine.getSnapshot(bucketId, streamId, snapOffset);
          if (!snap) {
            writeJson(res, 404, { error: 'snapshot_not_found' });
            return;
          }
          res.writeHead(200, {
            'Content-Type': snap.contentType,
            'Content-Length': snap.body.length,
            'Stream-Snapshot-Offset': encodeStreamOffset(snap.snapshotOffset),
            'Cache-Control': 'no-store',
          });
          res.end(method === 'HEAD' ? undefined : snap.body);
          return;
        }
        if (method === 'PUT') {
          const body = await readBody(req, MAX_STREAM_BODY_BYTES);
          const contentType =
            typeof req.headers['content-type'] === 'string'
              ? req.headers['content-type']
              : 'application/octet-stream';
          if (admissionHook?.admitSnapshot) {
            try {
              await admissionHook.admitSnapshot({
                claims,
                bucketId,
                streamId,
                snapshotOffset: snapOffset,
                body,
              });
            } catch (err) {
              writeJson(res, 400, {
                error: 'e2ee_snapshot_rejected',
                message: err instanceof Error ? err.message : String(err),
              });
              return;
            }
          }
          try {
            engine.putSnapshot(bucketId, streamId, snapOffset, body, contentType);
            res.writeHead(204, { 'Stream-Snapshot-Offset': encodeStreamOffset(snapOffset) });
            res.end();
          } catch (err) {
            if (err instanceof StreamNotFoundError) {
              writeJson(res, 404, { error: 'stream_not_found' });
            } else {
              writeJson(res, 400, {
                error: 'invalid_snapshot_offset',
                message: err instanceof Error ? err.message : String(err),
              });
            }
          }
          return;
        }
      }
      writeJson(res, 400, { error: 'invalid_snapshot_route' });
      return;
    }

    // 6. `/bootstrap` (multipart/mixed contract required by `@loro-dev/streams-client`)
    if (subroute === 'bootstrap' && method === 'GET') {
      const stream = engine.getStream(bucketId, streamId);
      if (!stream) {
        writeJson(res, 404, { error: 'stream_not_found' });
        return;
      }
      const latestSnapOffset = engine.getLatestSnapshotOffset(bucketId, streamId);
      const snap =
        latestSnapOffset !== null ? engine.getSnapshot(bucketId, streamId, latestSnapOffset) : null;
      const tail = engine.readFromOffset(bucketId, streamId, snap ? snap.snapshotOffset : 0);
      const parts: Array<{ contentType: string; body: Buffer }> = [
        snap
          ? { contentType: snap.contentType, body: snap.body }
          : { contentType: stream.contentType, body: Buffer.alloc(0) },
        ...tail.entries.map((entry) => ({ contentType: entry.contentType, body: entry.body })),
      ];
      const encoded = encodeMultipartMixed(parts);
      const nextOffsetStr = encodeStreamOffset(stream.nextOffset);
      const headers: http.OutgoingHttpHeaders = {
        'Content-Type': encoded.contentType,
        'Content-Length': encoded.body.length,
        'Stream-Next-Offset': nextOffsetStr,
        'Stream-Snapshot-Offset': snap ? encodeStreamOffset(snap.snapshotOffset) : '-1',
        'Stream-Up-To-Date': 'true',
        'Stream-Closed': stream.closed ? 'true' : 'false',
        'Stream-Cursor': nextOffsetStr,
        'Cache-Control': 'no-store',
      };
      res.writeHead(200, headers);
      res.end(encoded.body);
      return;
    }

    // 7. `/append-cas`
    if (subroute === 'append-cas' && method === 'POST') {
      const body = await readBody(req, MAX_STREAM_BODY_BYTES);
      const expectedRaw =
        url.searchParams.get('offset') ??
        (typeof req.headers['stream-expected-offset'] === 'string'
          ? req.headers['stream-expected-offset']
          : undefined) ??
        (typeof req.headers['if-match'] === 'string'
          ? req.headers['if-match'].replace(/^"|"$/g, '')
          : undefined);
      if (expectedRaw === undefined) {
        writeJson(res, 400, { error: 'missing_expected_offset' });
        return;
      }
      let expectedOffset: number;
      try {
        expectedOffset = decodeStreamOffset(expectedRaw);
      } catch {
        writeJson(res, 400, { error: 'invalid_expected_offset' });
        return;
      }
      if (admissionHook?.admitUpdate) {
        try {
          await admissionHook.admitUpdate({ claims, bucketId, streamId, body });
        } catch (err) {
          writeJson(res, 400, {
            error: 'e2ee_update_rejected',
            message: err instanceof Error ? err.message : String(err),
          });
          return;
        }
      }
      try {
        const result = engine.append(bucketId, streamId, body, {
          contentType:
            typeof req.headers['content-type'] === 'string'
              ? req.headers['content-type']
              : 'application/octet-stream',
          expectedOffset,
          autoCreate: expectedOffset === 0,
        });
        res.writeHead(204, {
          'Stream-Next-Offset': encodeStreamOffset(result.nextOffset),
        });
        res.end();
      } catch (err) {
        if (err instanceof StreamConflictError) {
          res.writeHead(409, {
            'Content-Type': 'application/json; charset=utf-8',
            'Stream-CAS-Mismatch': 'true',
            'Stream-Expected-Offset': encodeStreamOffset(expectedOffset),
            'Stream-Next-Offset': encodeStreamOffset(err.currentHead),
          });
          res.end(
            JSON.stringify({
              error: 'offset_conflict',
              currentOffset: encodeStreamOffset(err.currentHead),
            })
          );
        } else if (err instanceof StreamNotFoundError) {
          writeJson(res, 404, { error: 'stream_not_found' });
        } else {
          writeJson(res, 500, { error: 'internal_error' });
        }
      }
      return;
    }

    if (subroute) {
      writeJson(res, 404, { error: 'unknown_stream_subroute' });
      return;
    }

    // 8. Base stream lifecycle: PUT / HEAD / POST / GET / DELETE
    if (method === 'PUT') {
      const contentType =
        typeof req.headers['content-type'] === 'string'
          ? req.headers['content-type']
          : 'application/octet-stream';
      const { created, stream } = engine.createStream(bucketId, streamId, contentType);
      const body = await readBody(req, MAX_STREAM_BODY_BYTES);
      let nextOffset = stream.nextOffset;
      if (body.length > 0) {
        if (admissionHook?.admitUpdate) {
          await admissionHook.admitUpdate({ claims, bucketId, streamId, body });
        }
        nextOffset = engine.append(bucketId, streamId, body, { contentType }).nextOffset;
      }
      res.writeHead(created ? 201 : 200, {
        'Content-Type': stream.contentType,
        'Stream-Next-Offset': encodeStreamOffset(nextOffset),
      });
      res.end();
      return;
    }

    if (method === 'HEAD') {
      const stream = engine.getStream(bucketId, streamId);
      if (!stream) {
        res.writeHead(404);
        res.end();
        return;
      }
      const latestSnap = engine.getLatestSnapshotOffset(bucketId, streamId);
      const headers: http.OutgoingHttpHeaders = {
        'Content-Type': stream.contentType,
        'Stream-Next-Offset': encodeStreamOffset(stream.nextOffset),
        'Stream-Closed': stream.closed ? 'true' : 'false',
        'Stream-Extensions': 'append-cas',
        'Cache-Control': 'no-store',
      };
      if (latestSnap !== null) {
        headers['Stream-Snapshot-Offset'] = encodeStreamOffset(latestSnap);
      }
      res.writeHead(200, headers);
      res.end();
      return;
    }

    if (method === 'POST') {
      const body = await readBody(req, MAX_STREAM_BODY_BYTES);
      const contentType =
        typeof req.headers['content-type'] === 'string'
          ? req.headers['content-type']
          : 'application/octet-stream';
      if (admissionHook?.admitUpdate) {
        try {
          await admissionHook.admitUpdate({ claims, bucketId, streamId, body });
        } catch (err) {
          writeJson(res, 400, {
            error: 'e2ee_update_rejected',
            message: err instanceof Error ? err.message : String(err),
          });
          return;
        }
      }
      try {
        const result = engine.append(bucketId, streamId, body, {
          contentType,
          autoCreate: true,
        });
        res.writeHead(204, {
          'Stream-Next-Offset': encodeStreamOffset(result.nextOffset),
        });
        res.end();
      } catch (err) {
        writeJson(res, 500, {
          error: 'append_failed',
          message: err instanceof Error ? err.message : String(err),
        });
      }
      return;
    }

    if (method === 'DELETE') {
      const deleted = engine.deleteStream(bucketId, streamId);
      res.writeHead(deleted ? 204 : 404);
      res.end();
      return;
    }

    if (method === 'GET') {
      const offsetParam = url.searchParams.get('offset') ?? '0';
      const isNowOffset = offsetParam === 'now';
      const streamMeta = engine.getStream(bucketId, streamId);
      if (!streamMeta) {
        writeJson(res, 404, { error: 'stream_not_found' });
        return;
      }

      let offset: number;
      if (isNowOffset) {
        offset = streamMeta.nextOffset;
      } else {
        try {
          offset = decodeStreamOffset(offsetParam);
        } catch {
          writeJson(res, 400, { error: 'invalid_offset' });
          return;
        }
      }
      const liveMode = url.searchParams.get('live');

      let readResult;
      try {
        readResult = engine.readFromOffset(bucketId, streamId, offset);
      } catch (err) {
        if (err instanceof StreamNotFoundError) {
          writeJson(res, 404, { error: 'stream_not_found' });
          return;
        }
        throw err;
      }

      if (liveMode === 'long-poll' && readResult.entries.length === 0) {
        const ac = new AbortController();
        res.once('close', () => {
          if (!res.writableEnded) ac.abort();
        });
        const timeoutParam = Number(url.searchParams.get('timeout'));
        const timeoutMs =
          Number.isFinite(timeoutParam) && timeoutParam > 0
            ? Math.min(timeoutParam, 60_000)
            : defaultLongPollMs;
        const woke = await engine.waitForUpdate(bucketId, streamId, offset, timeoutMs, ac.signal);
        if (res.writableEnded || ac.signal.aborted) return;
        if (!woke) {
          const latestStream = engine.getStream(bucketId, streamId);
          const headNow = latestStream?.nextOffset ?? offset;
          const headStr = encodeStreamOffset(headNow);
          res.writeHead(204, {
            'Stream-Next-Offset': headStr,
            'Stream-Up-To-Date': 'true',
            'Stream-Closed': latestStream?.closed ? 'true' : 'false',
            'Stream-Cursor': headStr,
            ...(isNowOffset ? { 'Stream-Content-Offset': encodeStreamOffset(offset) } : {}),
            'Cache-Control': 'no-store',
          });
          res.end();
          return;
        }
        readResult = engine.readFromOffset(bucketId, streamId, offset);
      }

      if (liveMode === 'sse') {
        const initialHeadStr = encodeStreamOffset(offset);
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Stream-SSE-Data-Encoding': 'base64',
          'Stream-Next-Offset': initialHeadStr,
          'Stream-Cursor': initialHeadStr,
          'Stream-Closed': streamMeta.closed ? 'true' : 'false',
          ...(isNowOffset ? { 'Stream-Content-Offset': initialHeadStr } : {}),
          'Cache-Control': 'no-cache, no-transform',
          ...(req.httpVersionMajor < 2 ? { Connection: 'keep-alive' } : {}),
        });

        let cursorOffset = offset;
        const flushNewEntries = () => {
          const latest = engine.readFromOffset(bucketId, streamId, cursorOffset);
          for (const entry of latest.entries) {
            res.write(`event: data\ndata: ${entry.body.toString('base64')}\n\n`);
          }
          cursorOffset = latest.nextOffset;
          const nextStr = encodeStreamOffset(cursorOffset);
          res.write(
            `event: control\ndata: ${JSON.stringify({
              streamNextOffset: nextStr,
              streamCursor: nextStr,
              upToDate: true,
              streamClosed: latest.stream.closed,
            })}\n\n`
          );
        };

        flushNewEntries();
        const unsubscribe = engine.subscribe(bucketId, streamId, () => {
          if (!res.writableEnded) flushNewEntries();
        });
        const keepaliveTimer = setInterval(() => {
          if (res.writableEnded) return;
          const latestStream = engine.getStream(bucketId, streamId);
          const nextStr = encodeStreamOffset(cursorOffset);
          res.write(
            `: keepalive\n\nevent: control\ndata: ${JSON.stringify({
              streamNextOffset: nextStr,
              streamCursor: nextStr,
              upToDate: true,
              streamClosed: latestStream?.closed ?? false,
            })}\n\n`
          );
        }, 25_000);
        keepaliveTimer.unref?.();
        res.once('close', () => {
          clearInterval(keepaliveTimer);
          unsubscribe();
          if (!res.writableEnded) res.end();
        });
        return;
      }

      const nextStr = encodeStreamOffset(readResult.nextOffset);
      let outContentType = readResult.stream.contentType;
      let outPayload: Buffer;
      if (readResult.entries.length === 0) {
        outPayload = Buffer.alloc(0);
      } else if (readResult.entries.length === 1) {
        outContentType = readResult.entries[0]!.contentType;
        outPayload = readResult.entries[0]!.body;
      } else {
        const encoded = encodeMultipartMixed(
          readResult.entries.map((entry) => ({
            contentType: entry.contentType,
            body: entry.body,
          }))
        );
        outContentType = encoded.contentType;
        outPayload = encoded.body;
      }
      res.writeHead(200, {
        'Content-Type': outContentType,
        'Content-Length': outPayload.length,
        'Stream-Next-Offset': nextStr,
        'Stream-Up-To-Date': readResult.upToDate ? 'true' : 'false',
        'Stream-Closed': readResult.stream.closed ? 'true' : 'false',
        'Stream-Cursor': nextStr,
        ...(isNowOffset ? { 'Stream-Content-Offset': encodeStreamOffset(offset) } : {}),
        'Cache-Control': 'no-store',
      });
      res.end(outPayload);
      return;
    }

    writeJson(res, 405, { error: 'method_not_allowed' });
  };

  async function handleEphemeral(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    url: URL,
    bucketId: string,
    streamId: string,
    channel: string
  ): Promise<void> {
    const method = (req.method ?? 'GET').toUpperCase();
    if (method === 'POST' || method === 'PUT') {
      const body = await readBody(req, 2 * 1024 * 1024);
      const contentType =
        typeof req.headers['content-type'] === 'string'
          ? req.headers['content-type']
          : 'application/octet-stream';
      const entry = engine.publishEphemeral(bucketId, streamId, channel, body, contentType);
      res.writeHead(204, { 'Stream-Ephemeral-Seq': String(entry.seq) });
      res.end();
      return;
    }

    if (method === 'GET') {
      const liveMode = url.searchParams.get('live');
      const activeEntries = engine.readAllEphemeral(bucketId, streamId, channel);
      if (liveMode === 'sse') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Stream-SSE-Data-Encoding': 'base64',
          'Cache-Control': 'no-cache, no-transform',
          ...(req.httpVersionMajor < 2 ? { Connection: 'keep-alive' } : {}),
        });
        // `@loro-dev/streams-crdt` ephemeral SSE contract requires the very first
        // frame to be `event: bootstrap` (empty data when no peers are cached yet),
        // followed by `event: data` for any remaining cached peer snapshots and live updates.
        const firstPayload =
          activeEntries.length > 0 ? activeEntries[0]!.payload.toString('base64') : '';
        res.write(`event: bootstrap\ndata: ${firstPayload}\n\n`);
        for (let i = 1; i < activeEntries.length; i += 1) {
          res.write(`event: data\ndata: ${activeEntries[i]!.payload.toString('base64')}\n\n`);
        }
        const unsub = engine.subscribeEphemeral(bucketId, streamId, channel, (entry) => {
          if (!res.writableEnded) {
            res.write(`event: data\ndata: ${entry.payload.toString('base64')}\n\n`);
          }
        });
        const keepaliveTimer = setInterval(() => {
          if (!res.writableEnded) {
            res.write(': keepalive\n\n');
          }
        }, 15_000);
        keepaliveTimer.unref?.();
        res.once('close', () => {
          clearInterval(keepaliveTimer);
          unsub();
          if (!res.writableEnded) res.end();
        });
        return;
      }

      const existing = activeEntries.length > 0 ? activeEntries[activeEntries.length - 1]! : null;
      if (!existing) {
        res.writeHead(204);
        res.end();
        return;
      }
      res.writeHead(200, {
        'Content-Type': existing.contentType,
        'Content-Length': existing.payload.length,
        'Stream-Ephemeral-Seq': String(existing.seq),
        'Cache-Control': 'no-store',
      });
      res.end(existing.payload);
      return;
    }

    writeJson(res, 405, { error: 'method_not_allowed' });
  }
}
