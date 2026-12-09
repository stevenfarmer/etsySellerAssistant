import type { ListingReviewContext } from './listing-review-context.js';
import { etsyMediaUrl } from './listing-review-context.js';

const IMAGE_BYTES = 256 * 1024;
const TOTAL_BYTES = 1_500_000;
const DEADLINE_MS = 8000;
const MIME = new Set(['image/jpeg', 'image/png', 'image/webp']);

function imageSignatureMatches(bytes: Buffer, mime: string): boolean {
  if (mime === 'image/jpeg') return bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255]));
  if (mime === 'image/png')
    return bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  return bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP';
}

/** Read-only public thumbnail transport; never use listing authorization on media. */
export async function loadReviewPhotos(
  gallery: ListingReviewContext['gallery'],
  fetchMedia: typeof fetch,
) {
  const signal = AbortSignal.timeout(DEADLINE_MS);
  let remaining = TOTAL_BYTES;
  const previews: { position: number; type: 'image'; data: string; mimeType: string }[] = [];
  const missingPositions: number[] = [];
  for (const [index, photo] of (gallery?.images.items ?? []).entries()) {
    const position = index + 1;
    const url = etsyMediaUrl(photo.previewUrl);
    if (!url || signal.aborted || remaining === 0) {
      missingPositions.push(position);
      continue;
    }
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    let complete = false;
    try {
      const response = await fetchMedia(url, {
        method: 'GET',
        redirect: 'error',
        credentials: 'omit',
        signal,
      });
      const mimeType = response.headers.get('content-type')?.split(';')[0]?.trim() ?? '';
      const limit = Math.min(IMAGE_BYTES, remaining);
      reader = response.body?.getReader();
      if (
        !response.ok ||
        !reader ||
        !MIME.has(mimeType) ||
        Number(response.headers.get('content-length')) > limit
      ) {
        throw new Error('Preview unavailable');
      }
      const chunks: Uint8Array[] = [];
      let size = 0;
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) {
          complete = true;
          break;
        }
        size += chunk.value.byteLength;
        if (size > limit) throw new Error('Preview exceeds limit');
        chunks.push(chunk.value);
      }
      const bytes = Buffer.concat(chunks);
      if (!imageSignatureMatches(bytes, mimeType)) throw new Error('Unexpected image encoding');
      remaining -= size;
      previews.push({ position, type: 'image', mimeType, data: bytes.toString('base64') });
    } catch {
      missingPositions.push(position);
    } finally {
      if (reader && !complete) void reader.cancel().catch(() => {});
    }
  }
  return { previews, missingPositions };
}
