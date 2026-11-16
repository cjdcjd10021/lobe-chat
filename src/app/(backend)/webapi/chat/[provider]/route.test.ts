// @vitest-environment node
import { LobeRuntimeAI, ModelRuntime } from '@lobechat/model-runtime';
import * as safeFetch from '@lobechat/ssrf-safe-fetch';
import { ChatErrorType } from '@lobechat/types';
import { getXorPayload } from '@lobechat/utils/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { checkAuthMethod } from '@/app/(backend)/middleware/auth/utils';
import { LOBE_CHAT_AUTH_HEADER, OAUTH_AUTHORIZED } from '@/envs/auth';
import { initModelRuntimeFromDB } from '@/server/modules/ModelRuntime';

import { POST } from './route';

vi.mock('@/app/(backend)/middleware/auth/utils', () => ({
  checkAuthMethod: vi.fn(),
}));

vi.mock('@lobechat/utils/server', () => ({
  getXorPayload: vi.fn(),
}));

vi.mock('@/server/modules/ModelRuntime', () => ({
  initModelRuntimeFromDB: vi.fn(),
  createTraceOptions: vi.fn().mockReturnValue({}),
}));

vi.mock('@/envs/auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/envs/auth')>();
  return {
    ...actual,
  };
});

vi.mock('@/auth', () => ({
  auth: {
    api: {
      getSession: vi.fn().mockResolvedValue(null),
    },
  },
}));

// 模拟请求和响应
let request: Request;
beforeEach(() => {
  request = new Request(new URL('https://test.com'), {
    headers: {
      [LOBE_CHAT_AUTH_HEADER]: 'Bearer some-valid-token',
      [OAUTH_AUTHORIZED]: 'true',
    },
    method: 'POST',
    body: JSON.stringify({ model: 'test-model' }),
  });
});

afterEach(() => {
  // 清除模拟调用历史
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

describe('POST handler', () => {
  describe('init chat model', () => {
    it('should initialize ModelRuntime correctly with valid authorization', async () => {
      const mockParams = Promise.resolve({ provider: 'test-provider' });

      // 设置 getJWTPayload 的模拟返回值
      vi.mocked(getXorPayload).mockReturnValueOnce({
        apiKey: 'test-api-key',
        azureApiVersion: 'v1',
      });

      const mockRuntime: LobeRuntimeAI = { baseURL: 'abc', chat: vi.fn() };

      // Mock initModelRuntimeFromDB
      vi.mocked(initModelRuntimeFromDB).mockResolvedValue(new ModelRuntime(mockRuntime));

      // 调用 POST 函数
      await POST(request as unknown as Request, { params: mockParams });

      // 验证是否正确调用了模拟函数
      expect(getXorPayload).toHaveBeenCalledWith('Bearer some-valid-token');
      expect(initModelRuntimeFromDB).toHaveBeenCalledWith(
        expect.anything(),
        expect.any(String),
        'test-provider',
      );
    });

    it('should return Unauthorized error when LOBE_CHAT_AUTH_HEADER is missing', async () => {
      const mockParams = Promise.resolve({ provider: 'test-provider' });
      const requestWithoutAuthHeader = new Request(new URL('https://test.com'), {
        method: 'POST',
        body: JSON.stringify({ model: 'test-model' }),
      });

      const response = await POST(requestWithoutAuthHeader, { params: mockParams });

      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({
        body: {
          error: { errorType: 401 },
          provider: 'test-provider',
        },
        errorType: 401,
      });
    });

    it('should return InternalServerError error when throw a unknown error', async () => {
      const mockParams = Promise.resolve({ provider: 'test-provider' });
      vi.mocked(getXorPayload).mockImplementationOnce(() => {
        throw new Error('unknown error');
      });

      const response = await POST(request, { params: mockParams });

      expect(response.status).toBe(500);
      expect(await response.json()).toEqual({
        body: {
          error: {},
          provider: 'test-provider',
        },
        errorType: 500,
      });
    });
  });

  describe('chat', () => {
    it.each(['deepseek-flash', 'deepseek-v4-flash', 'deepseek-v4-flash-vision-exp'])(
      'sends image bytes to the DeepSeek runtime for %s',
      async (model) => {
        vi.mocked(getXorPayload).mockReturnValueOnce({ userId: 'abc' });
        const bytes = new Uint8Array([137, 80, 78, 71]);
        vi.spyOn(safeFetch, 'ssrfSafeFetch').mockResolvedValue(
          new Response(bytes, { headers: { 'content-type': 'image/png' } }),
        );
        const mockRuntime: LobeRuntimeAI = {
          baseURL: 'https://api.deepseek.com/v1',
          chat: vi.fn().mockResolvedValue(new Response('ok')),
        };
        vi.mocked(initModelRuntimeFromDB).mockResolvedValue(new ModelRuntime(mockRuntime));
        const payload = {
          messages: [
            {
              content: [
                { image_url: { url: 'https://storage.example.com/image.png' }, type: 'image_url' },
              ],
              role: 'user',
            },
          ],
          model,
        };
        const imageRequest = new Request('https://test.com', {
          body: JSON.stringify(payload),
          headers: { [LOBE_CHAT_AUTH_HEADER]: 'Bearer some-valid-token' },
          method: 'POST',
        });

        const response = await POST(imageRequest, {
          params: Promise.resolve({ provider: 'deepseek' }),
        });

        expect(response.status).toBe(200);
        expect(mockRuntime.chat).toHaveBeenCalledWith(
          {
            ...payload,
            messages: [
              {
                content: [
                  {
                    image_url: {
                      url: `data:image/png;base64,${Buffer.from(bytes).toString('base64')}`,
                    },
                    type: 'image_url',
                  },
                ],
                role: 'user',
              },
            ],
          },
          expect.anything(),
        );
      },
    );

    it('returns an actionable image error without calling DeepSeek when downloading fails', async () => {
      vi.mocked(getXorPayload).mockReturnValueOnce({ userId: 'abc' });
      vi.spyOn(safeFetch, 'ssrfSafeFetch').mockResolvedValue(new Response(null, { status: 403 }));
      const mockRuntime: LobeRuntimeAI = { baseURL: 'abc', chat: vi.fn() };
      vi.mocked(initModelRuntimeFromDB).mockResolvedValue(new ModelRuntime(mockRuntime));
      const imageRequest = new Request('https://test.com', {
        body: JSON.stringify({
          messages: [
            {
              content: [
                { image_url: { url: 'https://storage.example.com/image.png' }, type: 'image_url' },
              ],
              role: 'user',
            },
          ],
          model: 'deepseek-flash',
        }),
        headers: { [LOBE_CHAT_AUTH_HEADER]: 'Bearer some-valid-token' },
        method: 'POST',
      });

      const response = await POST(imageRequest, {
        params: Promise.resolve({ provider: 'deepseek' }),
      });

      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({
        body: {
          error: { code: 'image_download_failed', message: expect.stringContaining('HTTP 403') },
          provider: 'deepseek',
        },
        errorType: 400,
      });
      expect(mockRuntime.chat).not.toHaveBeenCalled();
    });

    it('should correctly handle chat completion with valid payload', async () => {
      vi.mocked(getXorPayload).mockReturnValueOnce({
        apiKey: 'test-api-key',
        azureApiVersion: 'v1',
        userId: 'abc',
      });

      const mockParams = Promise.resolve({ provider: 'test-provider' });
      const mockChatPayload = { message: 'Hello, world!' };
      request = new Request(new URL('https://test.com'), {
        headers: { [LOBE_CHAT_AUTH_HEADER]: 'Bearer some-valid-token' },
        method: 'POST',
        body: JSON.stringify(mockChatPayload),
      });

      const mockChatResponse: any = { success: true, message: 'Reply from agent' };
      const mockRuntime: LobeRuntimeAI = {
        baseURL: 'abc',
        chat: vi.fn().mockResolvedValue(mockChatResponse),
      };

      vi.mocked(initModelRuntimeFromDB).mockResolvedValue(new ModelRuntime(mockRuntime));

      const response = await POST(request as unknown as Request, { params: mockParams });

      expect(response).toEqual(mockChatResponse);
      expect(mockRuntime.chat).toHaveBeenCalledWith(mockChatPayload, {
        user: expect.any(String),
        signal: expect.anything(),
      });
    });

    it('should return an error response when chat completion fails', async () => {
      vi.mocked(getXorPayload).mockReturnValueOnce({
        apiKey: 'test-api-key',
        azureApiVersion: 'v1',
      });

      const mockParams = Promise.resolve({ provider: 'test-provider' });
      const mockChatPayload = { message: 'Hello, world!' };
      request = new Request(new URL('https://test.com'), {
        headers: { [LOBE_CHAT_AUTH_HEADER]: 'Bearer some-valid-token' },
        method: 'POST',
        body: JSON.stringify(mockChatPayload),
      });

      const mockErrorResponse = {
        errorType: ChatErrorType.InternalServerError,
        error: { errorMessage: 'Something went wrong', errorType: 500 },
        errorMessage: 'Something went wrong',
      };

      const mockRuntime: LobeRuntimeAI = {
        baseURL: 'abc',
        chat: vi.fn().mockRejectedValue(mockErrorResponse),
      };

      vi.mocked(initModelRuntimeFromDB).mockResolvedValue(new ModelRuntime(mockRuntime));

      const response = await POST(request, { params: mockParams });

      expect(response.status).toBe(500);
      expect(await response.json()).toEqual({
        body: {
          errorMessage: 'Something went wrong',
          error: {
            errorMessage: 'Something went wrong',
            errorType: 500,
          },
          provider: 'test-provider',
        },
        errorType: 500,
      });
    });
  });
});
