import { ssrfSafeFetch } from '@lobechat/ssrf-safe-fetch';
import { ChatErrorType, type OpenAIChatMessage } from '@lobechat/types';
import { inferContentTypeFromImageUrl } from '@lobechat/utils';

const MAX_IMAGE_BYTES = 32 * 1024 * 1024;
const IMAGE_DOWNLOAD_TIMEOUT = 30_000;
const IMAGE_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp']);

class ImageDownloadError extends Error {
  readonly error: { code: string; message: string };
  readonly errorType = ChatErrorType.BadRequest;

  constructor(location: string, reason: string) {
    const message = `无法读取图片（${location}：${reason}）。请重新上传图片后重试。`;
    super(message);
    this.error = { code: 'image_download_failed', message };
  }
}

// Download on our server so DeepSeek does not need network access to the image host.
// Only fetch the supplied URL: never derive arbitrary private storage keys from it.
export const inlineDeepSeekImages = async (
  messages: OpenAIChatMessage[],
  signal?: AbortSignal,
): Promise<OpenAIChatMessage[]> => {
  const downloads = new Map<string, Promise<string>>();

  const download = async (url: string, location: string): Promise<string> => {
    try {
      if (!/^https?:\/\//i.test(url)) throw new Error('unsupported URL');

      // ssrfSafeFetch passes size to node-fetch, limiting the body before buffering it.
      const options = {
        signal: AbortSignal.any([
          AbortSignal.timeout(IMAGE_DOWNLOAD_TIMEOUT),
          ...(signal ? [signal] : []),
        ]),
        size: MAX_IMAGE_BYTES,
      };
      const response = await ssrfSafeFetch(url, options);
      if (!response.ok) throw new ImageDownloadError(location, `HTTP ${response.status}`);

      const contentType = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
      const mimeType =
        !contentType || contentType === 'application/octet-stream'
          ? inferContentTypeFromImageUrl(url)
          : contentType;
      if (!IMAGE_MIME_TYPES.has(mimeType)) {
        throw new ImageDownloadError(location, '文件不是支持的图片格式');
      }

      const bytes = await response.arrayBuffer();
      if (!bytes.byteLength || bytes.byteLength > MAX_IMAGE_BYTES) {
        throw new ImageDownloadError(location, '图片为空或超过 32MB');
      }

      return `data:${mimeType};base64,${Buffer.from(bytes).toString('base64')}`;
    } catch (error) {
      if (error instanceof ImageDownloadError) throw error;
      // Do not include signed URLs, credentials, or response bodies in the chat error.
      throw new ImageDownloadError(location, '下载失败或超时');
    }
  };

  return Promise.all(
    messages.map(async (message, messageIndex) => {
      if (!Array.isArray(message.content)) return message;

      const content = await Promise.all(
        message.content.map(async (part, partIndex) => {
          if (part.type !== 'image_url' || part.image_url.url.startsWith('data:')) return part;

          const { url } = part.image_url;
          if (!downloads.has(url)) {
            downloads.set(url, download(url, `messages[${messageIndex}].content[${partIndex}]`));
          }
          const dataUrl = await downloads.get(url)!;

          return { ...part, image_url: { ...part.image_url, url: dataUrl } };
        }),
      );

      return { ...message, content };
    }),
  );
};
