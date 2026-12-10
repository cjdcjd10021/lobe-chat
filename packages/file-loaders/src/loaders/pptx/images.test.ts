// @vitest-environment node
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CFB } from 'xlsx';

import { extractPptxImages } from './images';
import { PptxLoader } from './index';

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/FooAAAAASUVORK5CYII=',
  'base64',
);
const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64');
const relNamespace = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const ns = `xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="${relNamespace}"`;
const rels = (entries: string) =>
  `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${entries}</Relationships>`;
const slide = (title: string, pictures: string) =>
  `<p:sld ${ns}><p:cSld><p:spTree><a:p><a:t>${title}</a:t></a:p><p:grpSp>${pictures}</p:grpSp></p:spTree></p:cSld></p:sld>`;
const pic = (id: string) => `<p:pic><p:blipFill><a:blip r:embed="${id}"/></p:blipFill></p:pic>`;
const rel = (id: string, type: string, target: string, external = false) =>
  `<Relationship Id="${id}" Type="${relNamespace}/${type}" Target="${target}" ${external ? 'TargetMode="External"' : ''}/>`;

function makeDeck() {
  const archive = CFB.utils.cfb_new();
  const parts: Record<string, Buffer | string> = {
    'ppt/presentation.xml': `<p:presentation ${ns}><p:sldIdLst><p:sldId id="257" r:id="second"/><p:sldId id="256" r:id="first"/></p:sldIdLst></p:presentation>`,
    'ppt/_rels/presentation.xml.rels': rels(
      rel('first', 'slide', 'slides/slide1.xml') + rel('second', 'slide', 'slides/slide2.xml'),
    ),
    'ppt/slides/slide1.xml': slide('Last', pic('shared') + pic('last')),
    'ppt/slides/slide2.xml': slide(
      'First',
      pic('unsupported') + pic('shared') + pic('shared') + pic('external') + pic('outside'),
    ),
    'ppt/slides/slide3.xml': slide('Unused', pic('orphan')),
    'ppt/slides/_rels/slide1.xml.rels': rels(
      rel('shared', 'image', '../media/a.png') + rel('last', 'image', '../media/last.gif'),
    ),
    'ppt/slides/_rels/slide2.xml.rels': rels(
      rel('shared', 'image', '/ppt/media/a.png') +
        rel('unsupported', 'image', '../media/vector.emf') +
        rel('external', 'image', 'https://example.invalid/no-fetch.png', true) +
        rel('outside', 'image', '../../unrelated.png'),
    ),
    'ppt/media/a.png': png,
    'ppt/media/last.gif': gif,
    'ppt/media/vector.emf': Buffer.from('unsupported vector'),
    'unrelated.png': png,
  };
  for (const [part, value] of Object.entries(parts))
    CFB.utils.cfb_add(archive, part, Buffer.from(value));
  return CFB.write(archive, { fileType: 'zip', type: 'buffer' }) as Buffer;
}

describe('extractPptxImages', () => {
  it('reads only embedded raster pictures, deduplicated per slide in presentation order', async () => {
    const result = await extractPptxImages(makeDeck());
    expect(result).toEqual({
      images: [
        { data: png, mimeType: 'image/png', slideNumber: 1 },
        { data: png, mimeType: 'image/png', slideNumber: 2 },
        { data: gif, mimeType: 'image/gif', slideNumber: 2 },
      ],
      omittedCount: 1,
    });
  });

  it('accounts for count and byte limits in the order pictures are presented', async () => {
    const result = await extractPptxImages(makeDeck(), { maxImages: 1 });
    expect(result.images.map((image) => image.slideNumber)).toEqual([1]);
    expect(result.omittedCount).toBe(3);
    expect(await extractPptxImages(makeDeck(), { maxBytes: 1 })).toEqual({
      images: [],
      omittedCount: 4,
    });
  });

  it('assigns the same slide numbers to the text of a reordered presentation', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'pptx-pictures-'));
    try {
      const file = path.join(directory, 'reordered.pptx');
      await writeFile(file, makeDeck());
      const pages = await new PptxLoader().loadPages(file);
      expect(pages.map((page) => [page.metadata.slideNumber, page.pageContent])).toEqual([
        [1, 'First'],
        [2, 'Last'],
      ]);
    } finally {
      await rm(directory, { recursive: true });
    }
  });
});
