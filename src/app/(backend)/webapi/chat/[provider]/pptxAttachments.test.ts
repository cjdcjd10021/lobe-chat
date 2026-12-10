// @vitest-environment node
import type { ModelRuntime } from '@lobechat/model-runtime';
import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { LOBE_CHAT_AUTH_HEADER } from '@/envs/auth';

import { POST } from './route';

const mock = vi.hoisted(() => ({
  cardOwner: vi.fn(),
  cards: vi.fn(),
  chat: vi.fn(),
  db: {},
  extract: vi.fn(),
  file: vi.fn(),
  fileOwner: vi.fn(),
  getBytes: vi.fn(),
  getMetadata: vi.fn(),
  payload: vi.fn(),
  session: vi.fn(),
}));

vi.mock('@/auth', () => ({ auth: { api: { getSession: mock.session } } }));
vi.mock('@lobechat/utils/server', () => ({ getXorPayload: mock.payload }));
vi.mock('@/database/core/db-adaptor', () => ({ getServerDB: () => mock.db }));
vi.mock('@/server/modules/ModelRuntime', () => ({
  initModelRuntimeFromDB: async () => ({ chat: mock.chat }),
}));
vi.mock('@/database/models/aiModel', () => ({
  AiModelModel: class {
    constructor(db: unknown, owner: string) {
      mock.cardOwner(db, owner);
    }
    getModelListByProviderId = mock.cards;
  },
}));
vi.mock('@/database/models/file', () => ({
  FileModel: class {
    constructor(db: unknown, owner: string) {
      mock.fileOwner(db, owner);
    }
    findById = mock.file;
  },
}));
vi.mock('@/server/services/file', () => ({
  FileService: class {
    getFileByteArray = mock.getBytes;
    getFileMetadata = mock.getMetadata;
  },
}));
vi.mock('@lobechat/file-loaders', () => ({ extractPptxImages: mock.extract }));

const owner = 'local-test-owner';
const deck = Buffer.from('synthetic presentation');
const picture = Buffer.from('synthetic picture');
const plain = { content: 'Slide text', role: 'user' };
const attached = { ...plain, attachedPptxIds: ['file-test-deck'] };

function request({
  provider = 'kimi',
  model = 'k3.1-pro',
  messages = [attached],
  customRuntime = false,
}: { provider?: string; model?: string; messages?: object[]; customRuntime?: boolean } = {}) {
  const req = new Request('https://test.invalid/chat', {
    body: JSON.stringify({ messages, model }),
    headers: { [LOBE_CHAT_AUTH_HEADER]: 'test' },
    method: 'POST',
  });
  return POST(req, {
    ...(customRuntime && { createRuntime: () => ({ chat: mock.chat }) as unknown as ModelRuntime }),
    params: Promise.resolve({ provider }),
  });
}

function expectNoFileRead() {
  expect(mock.fileOwner).not.toHaveBeenCalled();
  expect(mock.file).not.toHaveBeenCalled();
  expect(mock.getMetadata).not.toHaveBeenCalled();
  expect(mock.getBytes).not.toHaveBeenCalled();
  expect(mock.extract).not.toHaveBeenCalled();
}

beforeEach(() => {
  vi.resetAllMocks();
  mock.session.mockResolvedValue({ user: { id: owner } });
  mock.payload.mockReturnValue({ userId: owner });
  mock.cards.mockResolvedValue(
    ['k3.1-pro', 'k3.1-pro-highspeed'].map((id) => ({ id, abilities: { vision: true } })),
  );
  mock.file.mockResolvedValue({
    fileHash: createHash('sha256').update(deck).digest('hex'),
    name: 'test.pptx',
    url: 'object-test',
  });
  mock.getMetadata.mockResolvedValue({ contentLength: deck.length });
  mock.getBytes.mockResolvedValue(deck);
  mock.extract.mockResolvedValue({
    images: [{ data: picture, mimeType: 'image/png', slideNumber: 2 }],
    omittedCount: 0,
  });
  mock.chat.mockResolvedValue(new Response('ok'));
});

describe('PPTX attachments on the chat route', () => {
  it.each(['k3.1-pro', 'k3.1-pro-highspeed'])(
    'reads the verified owner’s file for %s and sends an image part',
    async (model) => {
      expect((await request({ model })).status).toBe(200);
      expect(mock.cardOwner).toHaveBeenCalledWith(mock.db, owner);
      expect(mock.cards).toHaveBeenCalledWith('kimi');
      expect(mock.fileOwner).toHaveBeenCalledWith(mock.db, owner);
      expect(mock.file).toHaveBeenCalledWith('file-test-deck');
      expect(mock.getBytes).toHaveBeenCalledWith('object-test');
      expect(mock.chat.mock.calls[0][0].messages).toEqual([
        {
          role: 'user',
          content: [
            { text: plain.content, type: 'text' },
            { text: expect.stringContaining('2'), type: 'text' },
            {
              image_url: { url: 'data:image/png;base64,' + picture.toString('base64') },
              type: 'image_url',
            },
          ],
        },
      ]);
    },
  );

  it.each([
    { name: 'unverified caller', verified: null },
    { name: 'different authenticated account', verified: 'other-test-owner' },
    { name: 'custom runtime', verified: owner, customRuntime: true },
    { name: 'different provider', verified: owner, provider: 'other' },
    { name: 'different model', verified: owner, model: 'k3' },
  ])(
    'strips the attachment field without private lookups for $name',
    async ({ verified, ...options }) => {
      mock.session.mockResolvedValue(verified ? { user: { id: verified } } : null);
      expect((await request(options)).status).toBe(200);
      expect(mock.cards).not.toHaveBeenCalled();
      expectNoFileRead();
      expect(mock.chat.mock.calls[0][0].messages).toEqual([plain]);
    },
  );

  it.each([
    [{ id: 'k3.1-pro', abilities: { vision: false } }],
    [{ id: 'k3.1-pro' }],
    [{ id: 'k3', abilities: { vision: true } }],
  ])('preserves the text if this model has no confirmed vision capability', async (card) => {
    mock.cards.mockResolvedValue([card]);
    expect((await request()).status).toBe(200);
    expect(mock.cards).toHaveBeenCalledWith('kimi');
    expectNoFileRead();
    expect(mock.chat.mock.calls[0][0].messages).toEqual([plain]);
  });

  it('preserves ordinary chat messages without querying attachment permissions or files', async () => {
    const messages = [plain, { role: 'assistant', content: 'Reply' }];
    expect((await request({ messages })).status).toBe(200);
    expect(mock.cards).not.toHaveBeenCalled();
    expectNoFileRead();
    expect(mock.chat.mock.calls[0][0].messages).toEqual(messages);
  });
});
