// @vitest-environment node
import type { OpenAIChatMessage } from '@lobechat/types';
import { strToU8, zipSync } from 'fflate';
import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { LobeChatDatabase } from '@/database/type';

import { resolveKimiPptxAttachments } from '../resolveKimiPptxAttachments';

const store = vi.hoisted(() => ({
  findById: vi.fn(),
  getFileByteArray: vi.fn(),
  getFileMetadata: vi.fn(),
  owner: vi.fn(),
}));
vi.mock('@/database/models/file', () => ({
  FileModel: class {
    constructor(db: unknown, owner: string) {
      store.owner(db, owner);
    }
    findById = store.findById;
  },
}));
vi.mock('../index', () => ({
  FileService: class {
    getFileMetadata = store.getFileMetadata;
    getFileByteArray = store.getFileByteArray;
  },
}));

const png =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/FooAAAAASUVORK5CYII=';
const namespace = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const deck = zipSync({
  'ppt/slides/slide1.xml': strToU8(
    `<p:sld xmlns:p="urn:p" xmlns:a="urn:a" xmlns:r="${namespace}"><p:pic><a:blip r:embed="img"/></p:pic></p:sld>`,
  ),
  'ppt/slides/_rels/slide1.xml.rels': strToU8(
    `<Relationships><Relationship Id="img" Type="${namespace}/image" Target="../media/a.png"/></Relationships>`,
  ),
  'ppt/media/a.png': Buffer.from(png, 'base64'),
});
const db = {} as LobeChatDatabase;
const file = {
  fileHash: createHash('sha256').update(deck).digest('hex'),
  name: 'diagram.pptx',
  url: 'uploads/slides.pptx',
};
const message: OpenAIChatMessage = {
  attachedPptxIds: ['deck', 'deck'],
  content: 'Explain the slide',
  role: 'user',
};

describe('resolveKimiPptxAttachments', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    store.findById.mockResolvedValue(file);
    store.getFileMetadata.mockResolvedValue({ contentLength: deck.byteLength });
    store.getFileByteArray.mockResolvedValue(deck);
  });

  it('sends the original embedded picture with its slide number and keeps the user text', async () => {
    const result = await resolveKimiPptxAttachments([message], db, 'owner');
    expect(store.owner).toHaveBeenCalledWith(db, 'owner');
    expect(store.findById.mock.calls).toEqual([['deck']]);
    expect(store.getFileByteArray).toHaveBeenCalledWith(file.url);
    expect(result).toEqual([
      {
        role: 'user',
        content: [
          { text: 'Explain the slide', type: 'text' },
          { text: '[diagram.pptx · 第 1 页附图]', type: 'text' },
          { image_url: { url: 'data:image/png;base64,' + png }, type: 'image_url' },
        ],
      },
    ]);
    expect(message.content).toBe('Explain the slide');
  });

  it('removes private references without reading storage for unverified or non-user messages', async () => {
    const clean = { content: message.content, role: 'user' };
    expect(await resolveKimiPptxAttachments([message], db)).toEqual([clean]);
    expect(store.owner).not.toHaveBeenCalled();
    expect(
      await resolveKimiPptxAttachments([{ ...message, role: 'assistant' }], db, 'owner'),
    ).toEqual([{ ...clean, role: 'assistant' }]);
    expect(store.findById).not.toHaveBeenCalled();
    expect(store.getFileByteArray).not.toHaveBeenCalled();
  });

  it('does not read unknown files or renamed non-presentations', async () => {
    store.findById
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce({ ...file, name: 'text.txt' });
    const [result] = await resolveKimiPptxAttachments(
      [{ ...message, attachedPptxIds: ['other', 'text'] }],
      db,
      'owner',
    );
    expect(result.content).toEqual([{ text: message.content, type: 'text' }]);
    expect(store.getFileMetadata).not.toHaveBeenCalled();
  });

  it('keeps the text on an oversized upload and when stored bytes no longer match the upload', async () => {
    store.getFileMetadata.mockResolvedValueOnce({ contentLength: 101 * 1024 * 1024 });
    store.findById
      .mockResolvedValueOnce(file)
      .mockResolvedValueOnce({ ...file, fileHash: 'changed' });
    const [result] = await resolveKimiPptxAttachments(
      [{ ...message, attachedPptxIds: ['big', 'changed'] }],
      db,
      'owner',
    );
    expect(store.getFileByteArray).toHaveBeenCalledTimes(1);
    expect(result.content).toEqual([
      { text: message.content, type: 'text' },
      { text: expect.stringContaining('过大'), type: 'text' },
      { text: expect.stringContaining('保留可用文字'), type: 'text' },
    ]);
  });
});
