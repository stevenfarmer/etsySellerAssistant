import { execFile } from 'node:child_process';
import { access, mkdtemp, rm, writeFile, constants } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { etsyMediaUrl, type ListingReviewContext } from './listing-review-context.js';

const exec = promisify(execFile);
const SANDBOX = '/usr/bin/sandbox-exec';
const HELPER = fileURLToPath(new URL('../../tools/etsy-video-frames', import.meta.url));
const MAX_BYTES = 16 * 1024 * 1024;
const VIDEO_TYPES = new Set(['video/mp4', 'video/quicktime']);
interface Frame {
  readonly timestampSeconds: number;
  readonly data: string;
}
interface Samples {
  readonly durationSeconds: number;
  readonly frames: readonly Frame[];
}
export type VideoDecoder = (bytes: Uint8Array) => Promise<Samples>;

function validSamples(value: unknown): value is Samples {
  if (!value || typeof value !== 'object') return false;
  const { durationSeconds, frames } = value as Partial<Samples>;
  return (
    typeof durationSeconds === 'number' &&
    Number.isFinite(durationSeconds) &&
    durationSeconds > 0 &&
    durationSeconds <= 16 &&
    Array.isArray(frames) &&
    frames.length >= 2 &&
    frames.length <= 5 &&
    frames.every(
      (frame: Frame, index) =>
        frame &&
        typeof frame.timestampSeconds === 'number' &&
        Number.isFinite(frame.timestampSeconds) &&
        frame.timestampSeconds >= 0 &&
        frame.timestampSeconds <= durationSeconds &&
        (!index || frame.timestampSeconds > frames[index - 1].timestampSeconds) &&
        typeof frame.data === 'string' &&
        frame.data.length > 0 &&
        frame.data.length <= 120_000 &&
        /^[A-Za-z0-9+/]+={0,2}$/.test(frame.data) &&
        Buffer.from(frame.data, 'base64')
          .subarray(0, 3)
          .equals(Buffer.from([255, 216, 255])),
    )
  );
}

export async function localVideoDecoder(): Promise<VideoDecoder | undefined> {
  if (process.platform !== 'darwin') return undefined;
  try {
    await Promise.all([access(HELPER, constants.X_OK), access(SANDBOX, constants.X_OK)]);
  } catch {
    return undefined;
  }
  return async (bytes) => {
    const directory = await mkdtemp(join(tmpdir(), 'etsy-review-video-'));
    try {
      const clip = join(directory, 'clip.mov');
      await writeFile(clip, bytes, { flag: 'wx', mode: 0o600 });
      const { stdout } = await exec(
        SANDBOX,
        ['-p', '(version 1)(allow default)(deny network*)', HELPER, clip],
        {
          cwd: directory,
          env: { HOME: directory, PATH: '/usr/bin:/bin' },
          timeout: 7000,
          killSignal: 'SIGKILL',
          maxBuffer: 650_000,
          encoding: 'utf8',
        },
      );
      const result: unknown = JSON.parse(stdout);
      if (!validSamples(result)) throw new Error('Unexpected video frame output');
      return result;
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  };
}

async function downloadVideo(url: string, fetchMedia: typeof fetch) {
  const response = await fetchMedia(url, {
    method: 'GET',
    credentials: 'omit',
    redirect: 'error',
    signal: AbortSignal.timeout(6000),
  });
  const mime = response.headers.get('content-type')?.split(';')[0]?.trim() ?? '';
  const reader = response.body?.getReader();
  let complete = false;
  try {
    if (
      !response.ok ||
      !reader ||
      !VIDEO_TYPES.has(mime) ||
      Number(response.headers.get('content-length')) > MAX_BYTES
    )
      throw new Error('Unavailable video');
    let size = 0;
    const chunks: Uint8Array[] = [];
    for (;;) {
      const part = await reader.read();
      if (part.done) {
        complete = true;
        break;
      }
      size += part.value.byteLength;
      if (size > MAX_BYTES) throw new Error('Video too large');
      chunks.push(part.value);
    }
    const bytes = Buffer.concat(chunks);
    if (bytes.length < 12 || bytes.toString('ascii', 4, 8) !== 'ftyp')
      throw new Error('Unexpected video type');
    return bytes;
  } finally {
    if (reader && !complete) void reader.cancel().catch(() => {});
  }
}

export async function loadReviewVideos(
  gallery: ListingReviewContext['gallery'],
  fetchMedia: typeof fetch,
  decoder: VideoDecoder | undefined,
) {
  const items = gallery?.videos.items ?? [];
  return Promise.all(
    items.map(async (video, index) => {
      const position = index + 1;
      const url = etsyMediaUrl(video.playbackUrl);
      if (!url || !decoder || index >= 2) return { position, status: 'not_sampled' as const };
      try {
        const result = await decoder(await downloadVideo(url, fetchMedia));
        if (!validSamples(result)) throw new Error('Invalid sample');
        return { position, status: 'sampled' as const, ...result };
      } catch {
        return { position, status: 'not_sampled' as const };
      }
    }),
  );
}
