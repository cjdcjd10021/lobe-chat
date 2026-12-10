import { extractPptxImages } from '@lobechat/file-loaders';
import type { OpenAIChatMessage, UserMessageContentPart } from '@lobechat/types';
import { createHash } from 'node:crypto';

import { FileModel } from '@/database/models/file';
import type { LobeChatDatabase } from '@/database/type';

import { FileService } from './index';

// Limit work across the whole conversation. Recent attachments get the image budget first.
const maxSourceBytes = 100 * 1024 * 1024;
const maxOutputBytes = 12 * 1024 * 1024;
const maxPictures = 32;
const maxDecks = 8;

/** Resolve slides from the authenticated user's stored originals, including earlier uploads. */
export async function resolveKimiPptxAttachments(
  messages: OpenAIChatMessage[],
  db: LobeChatDatabase,
  verifiedUserId?: string,
): Promise<OpenAIChatMessage[]> {
  const result = [...messages];
  const files = verifiedUserId ? new FileModel(db, verifiedUserId) : undefined;
  const storage = verifiedUserId ? new FileService(db, verifiedUserId) : undefined;
  let sourceBytesLeft = maxSourceBytes;
  let outputBytesLeft = maxOutputBytes;
  let picturesLeft = maxPictures;
  let decksLeft = maxDecks;

  for (let index = result.length - 1; index >= 0; index--) {
    const message = result[index];
    if (!('attachedPptxIds' in message)) continue;
    const { attachedPptxIds, ...clean } = message;
    result[index] = clean;
    if (
      !files ||
      !storage ||
      clean.role !== 'user' ||
      !Array.isArray(attachedPptxIds) ||
      !attachedPptxIds.length
    )
      continue;

    const parts: UserMessageContentPart[] =
      typeof clean.content === 'string'
        ? [{ text: clean.content, type: 'text' }]
        : [...clean.content];
    result[index] = { ...clean, content: parts };
    for (const id of new Set(attachedPptxIds)) {
      if (!decksLeft || !picturesLeft || !outputBytesLeft) {
        parts.push({ text: '[其余演示文稿图片已超过本次请求的图片限额。]', type: 'text' });
        break;
      }
      if (typeof id !== 'string' || !id.length || id.length > 128) continue;
      decksLeft--;
      try {
        const file = await files.findById(id);
        if (!file || !/\.pptx$/i.test(file.name) || !file.fileHash) continue;
        const { contentLength } = await storage.getFileMetadata(file.url);
        if (
          !Number.isSafeInteger(contentLength) ||
          contentLength <= 0 ||
          contentLength > sourceBytesLeft
        ) {
          parts.push({ text: '[演示文稿过大，无法读取其中的图片。]', type: 'text' });
          continue;
        }
        sourceBytesLeft -= contentLength;
        const deck = await storage.getFileByteArray(file.url);
        if (
          deck.byteLength !== contentLength ||
          createHash('sha256').update(deck).digest('hex') !== file.fileHash
        )
          throw new Error('Presentation does not match the uploaded file');
        const { images, omittedCount } = await extractPptxImages(
          Buffer.from(deck.buffer, deck.byteOffset, deck.byteLength),
          {
            maxBytes: 64 * 1024 * 1024,
            maxImages: picturesLeft,
          },
        );
        let omitted = omittedCount;
        for (const image of images) {
          let { data, mimeType } = image;
          // Retain original small graphics. Scale large photos to fit the provider request.
          if (data.byteLength > 480 * 1024 || data.byteLength > outputBytesLeft) {
            try {
              const { default: sharp } = await import('sharp');
              data = await sharp(data, { limitInputPixels: 64_000_000 })
                .rotate()
                .resize({ width: 2048, height: 2048, fit: 'inside', withoutEnlargement: true })
                .flatten({ background: '#fff' })
                .jpeg({ quality: 82 })
                .toBuffer();
              mimeType = 'image/jpeg';
            } catch {
              // The original can still be used when it fits the upstream image limit.
            }
          }
          if (data.byteLength > outputBytesLeft || data.byteLength > 10 * 1024 * 1024) {
            omitted++;
            continue;
          }
          outputBytesLeft -= data.byteLength;
          picturesLeft--;
          parts.push(
            { text: `[${file.name} · 第 ${image.slideNumber} 页附图]`, type: 'text' },
            {
              image_url: { url: `data:${mimeType};base64,${data.toString('base64')}` },
              type: 'image_url',
            },
          );
        }
        if (omitted)
          parts.push({ text: `[另有 ${omitted} 张附图因格式或大小限制未载入。]`, type: 'text' });
      } catch {
        parts.push({ text: '[无法读取此演示文稿中的图片，已保留可用文字。]', type: 'text' });
      }
    }
  }
  return result;
}
