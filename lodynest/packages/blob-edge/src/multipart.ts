export interface MultipartPart {
  name: string;
  filename?: string;
  contentType?: string;
  data: Buffer;
}

/**
 * Minimal, strict RFC 7578 `multipart/form-data` parser for avatar and image uploads.
 */
export function parseMultipartFormData(contentTypeHeader: string, body: Buffer): MultipartPart[] {
  const match = contentTypeHeader.match(/boundary=(?:"([^"]+)"|([^;\s]+))/i);
  const boundary = match?.[1] ?? match?.[2];
  if (!boundary) {
    throw new Error('Missing multipart boundary in Content-Type header');
  }

  const delimiter = Buffer.from(`--${boundary}`, 'latin1');
  const headerSep = Buffer.from('\r\n\r\n', 'latin1');
  const parts: MultipartPart[] = [];

  let cursor = body.indexOf(delimiter);
  if (cursor === -1) {
    throw new Error('Multipart boundary not found in body');
  }

  while (cursor !== -1) {
    let partStart = cursor + delimiter.length;
    // Check closing `--`
    if (body[partStart] === 0x2d && body[partStart + 1] === 0x2d) {
      break;
    }
    if (body[partStart] === 0x0d && body[partStart + 1] === 0x0a) {
      partStart += 2;
    }
    const nextBoundary = body.indexOf(delimiter, partStart);
    if (nextBoundary === -1) break;

    let partEnd = nextBoundary;
    if (partEnd >= 2 && body[partEnd - 2] === 0x0d && body[partEnd - 1] === 0x0a) {
      partEnd -= 2;
    }

    const headerEnd = body.indexOf(headerSep, partStart);
    if (headerEnd === -1 || headerEnd > partEnd) {
      cursor = nextBoundary;
      continue;
    }

    const rawHeaders = body.subarray(partStart, headerEnd).toString('utf8');
    const data = body.subarray(headerEnd + 4, partEnd);

    let name = '';
    let filename: string | undefined;
    let contentType: string | undefined;

    for (const line of rawHeaders.split('\r\n')) {
      const colon = line.indexOf(':');
      if (colon === -1) continue;
      const key = line.slice(0, colon).trim().toLowerCase();
      const value = line.slice(colon + 1).trim();
      if (key === 'content-disposition') {
        const nameMatch = value.match(/\bname="([^"]+)"/i);
        if (nameMatch?.[1]) name = nameMatch[1];
        const fileMatch = value.match(/\bfilename="([^"]*)"/i);
        if (fileMatch?.[1] !== undefined) filename = fileMatch[1];
      } else if (key === 'content-type') {
        contentType = value;
      }
    }

    if (name) {
      parts.push({
        name,
        ...(filename !== undefined ? { filename } : {}),
        ...(contentType !== undefined ? { contentType } : {}),
        data: Buffer.from(data),
      });
    }
    cursor = nextBoundary;
  }

  return parts;
}
