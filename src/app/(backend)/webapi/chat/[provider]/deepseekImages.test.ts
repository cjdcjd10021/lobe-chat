// @vitest-environment node
import * as safeFetch from '@lobechat/ssrf-safe-fetch';
import { type OpenAIChatMessage } from '@lobechat/types';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { inlineDeepSeekImages } from './deepseekImages';

const pngBytes = new Uint8Array([137, 80, 78, 71]);
const dataUrl = `data:image/png;base64,${Buffer.from(pngBytes).toString('base64')}`;
const signedUrl =
  'https://bucket.account.r2.cloudflarestorage.com/files/a.png?X-Amz-Signature=secret';
const imageMessage = (url = signedUrl): OpenAIChatMessage => ({
  content: [
    { text: 'What is in the image?', type: 'text' },
    { image_url: { detail: 'high', url }, type: 'image_url' },
  ],
  role: 'user',
});

afterEach(() => vi.restoreAllMocks());

describe('inlineDeepSeekImages', () => {
  it('sends signed R2 image bytes while preserving message content and image detail', async () => {
    const fetch = vi
      .spyOn(safeFetch, 'ssrfSafeFetch')
      .mockResolvedValue(new Response(pngBytes, { headers: { 'content-type': 'image/png' } }));
    const original = imageMessage();
    const result = await inlineDeepSeekImages([original]);

    expect(result).toEqual([imageMessage(dataUrl)]);
    expect(original).toEqual(imageMessage());
    expect(fetch).toHaveBeenCalledWith(
      signedUrl,
      expect.objectContaining({ signal: expect.any(AbortSignal), size: 32 * 1024 * 1024 }),
    );
  });

  it('does not fetch text or existing base64 images', async () => {
    const fetch = vi.spyOn(safeFetch, 'ssrfSafeFetch');
    const messages: OpenAIChatMessage[] = [
      { content: 'hello', role: 'user' },
      imageMessage(dataUrl),
    ];

    expect(await inlineDeepSeekImages(messages)).toEqual(messages);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('loads a repeated image only once across conversation history', async () => {
    const fetch = vi
      .spyOn(safeFetch, 'ssrfSafeFetch')
      .mockResolvedValue(new Response(pngBytes, { headers: { 'content-type': 'image/png' } }));

    expect(await inlineDeepSeekImages([imageMessage(), imageMessage()])).toEqual([
      imageMessage(dataUrl),
      imageMessage(dataUrl),
    ]);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('infers the format for storage objects served as octet-stream', async () => {
    vi.spyOn(safeFetch, 'ssrfSafeFetch').mockResolvedValue(
      new Response(pngBytes, { headers: { 'content-type': 'application/octet-stream' } }),
    );

    expect(await inlineDeepSeekImages([imageMessage()])).toEqual([imageMessage(dataUrl)]);
  });

  it.each([403, 404, 500])(
    'fails explicitly on HTTP %s instead of dropping an image',
    async (status) => {
      vi.spyOn(safeFetch, 'ssrfSafeFetch').mockResolvedValue(new Response(null, { status }));

      await expect(inlineDeepSeekImages([imageMessage()])).rejects.toMatchObject({
        error: {
          code: 'image_download_failed',
          message: expect.stringContaining(`HTTP ${status}`),
        },
        errorType: 400,
      });
    },
  );

  it('sanitizes fetch failures, including private network refusals', async () => {
    vi.spyOn(safeFetch, 'ssrfSafeFetch').mockRejectedValue(new Error(`Blocked ${signedUrl}`));

    const error = await inlineDeepSeekImages([imageMessage()]).catch((e: unknown) => e);
    expect(error).toMatchObject({ errorType: 400 });
    expect(JSON.stringify(error)).not.toContain('secret');
    expect(JSON.stringify(error)).not.toContain('https://');
  });

  it('rejects non-HTTP URLs without fetching them', async () => {
    const fetch = vi.spyOn(safeFetch, 'ssrfSafeFetch');

    await expect(inlineDeepSeekImages([imageMessage('file:///private.png')])).rejects.toMatchObject(
      {
        errorType: 400,
      },
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  it('rejects HTML error pages returned with HTTP 200', async () => {
    vi.spyOn(safeFetch, 'ssrfSafeFetch').mockResolvedValue(
      new Response('<html>Access denied</html>', { headers: { 'content-type': 'text/html' } }),
    );

    await expect(inlineDeepSeekImages([imageMessage()])).rejects.toMatchObject({ errorType: 400 });
  });

  it.each([0, 32 * 1024 * 1024 + 1])('rejects invalid image size %s', async (size) => {
    vi.spyOn(safeFetch, 'ssrfSafeFetch').mockResolvedValue(
      new Response(new Uint8Array(size), { headers: { 'content-type': 'image/png' } }),
    );

    await expect(inlineDeepSeekImages([imageMessage()])).rejects.toMatchObject({ errorType: 400 });
  });

  it('propagates request cancellation to the image fetch', async () => {
    const controller = new AbortController();
    const fetch = vi
      .spyOn(safeFetch, 'ssrfSafeFetch')
      .mockResolvedValue(new Response(pngBytes, { headers: { 'content-type': 'image/png' } }));
    await inlineDeepSeekImages([imageMessage()], controller.signal);
    controller.abort();

    expect(fetch.mock.calls[0][1]?.signal?.aborted).toBe(true);
  });
});
