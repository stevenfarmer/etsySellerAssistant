import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { ReadableStream } from 'node:stream/web';
import test from 'node:test';
import { loadReviewPhotos } from '../dist/src/etsy/review-photos.js';
import { loadReviewVideos } from '../dist/src/etsy/review-videos.js';

test('photo review cancels oversized streams and never attaches their contents', async () => {
  let cancelled = false;
  const gallery = { images: { items: [{ previewUrl: 'https://i.etsystatic.com/large.jpg' }] } };
  const result = await loadReviewPhotos(
    gallery,
    async () =>
      new globalThis.Response(
        new ReadableStream({
          pull(controller) {
            controller.enqueue(new Uint8Array(256 * 1024 + 1));
          },
          cancel() {
            cancelled = true;
          },
        }),
        { headers: { 'content-type': 'image/jpeg' } },
      ),
  );
  assert.deepEqual(result, { previews: [], missingPositions: [1] });
  assert.equal(cancelled, true);
});

test('video review skips downloads without a decoder and bounds decoding to two clips', async () => {
  const gallery = {
    videos: {
      items: Array.from({ length: 3 }, (_, i) => ({
        playbackUrl: `https://v.etsystatic.com/${i}.mp4`,
      })),
    },
  };
  let downloads = 0;
  const fetchMedia = async () => {
    downloads += 1;
    return new globalThis.Response(Buffer.from([0, 0, 0, 12, 102, 116, 121, 112, 0, 0, 0, 0]), {
      headers: { 'content-type': 'video/mp4' },
    });
  };
  const unsampled = [1, 2, 3].map((position) => ({ position, status: 'not_sampled' }));
  assert.deepEqual(await loadReviewVideos(gallery, fetchMedia, undefined), unsampled);
  assert.equal(downloads, 0);
  let decodes = 0;
  assert.deepEqual(
    await loadReviewVideos(gallery, fetchMedia, async () => {
      decodes += 1;
      return { durationSeconds: 3, frames: [{ timestampSeconds: 1, data: 'invalid' }] };
    }),
    unsampled,
  );
  assert.equal(downloads, 2);
  assert.equal(decodes, 2);
});

test('video review rejects oversized bodies before decoding and cancels the stream', async () => {
  let cancelled = false;
  let decodes = 0;
  const gallery = { videos: { items: [{ playbackUrl: 'https://v.etsystatic.com/large.mp4' }] } };
  const result = await loadReviewVideos(
    gallery,
    async () =>
      new globalThis.Response(
        new ReadableStream({
          pull(controller) {
            controller.enqueue(new Uint8Array(1024 * 1024));
          },
          cancel() {
            cancelled = true;
          },
        }),
        { headers: { 'content-type': 'video/mp4' } },
      ),
    async () => {
      decodes += 1;
      throw new Error('Oversized clips must not reach the decoder');
    },
  );
  assert.deepEqual(result, [{ position: 1, status: 'not_sampled' }]);
  assert.equal(cancelled, true);
  assert.equal(decodes, 0);
});
