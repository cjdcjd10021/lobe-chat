import { posix } from 'node:path';

import { parseString, readZipParts } from '../../utils/parser-utils';

const presentation = 'ppt/presentation.xml';
const slidePart = /^ppt\/slides\/slide\d+\.xml$/;
const slideRels = /^ppt\/slides\/_rels\/slide\d+\.xml\.rels$/;

const relationshipFile = (part: string) =>
  posix.join(posix.dirname(part), '_rels', posix.basename(part) + '.rels');

function relationships(xml: string, sourcePart: string, type: 'image' | 'slide') {
  const targets = new Map<string, string>();
  for (const rel of Array.from(parseString(xml).getElementsByTagNameNS('*', 'Relationship'))) {
    if (
      !rel.getAttribute('Type')?.endsWith('/' + type) ||
      rel.getAttribute('TargetMode') === 'External'
    )
      continue;
    const target = rel.getAttribute('Target');
    const id = rel.getAttribute('Id');
    if (!id || !target || /^(?:[a-z][\w+.-]*:|\/\/)/i.test(target)) continue;
    let part: string;
    try {
      const decoded = decodeURIComponent(target);
      part = posix.normalize(
        decoded.startsWith('/') ? decoded.slice(1) : posix.join(posix.dirname(sourcePart), decoded),
      );
    } catch {
      continue;
    }
    if (type === 'image' ? part.startsWith('ppt/media/') : slidePart.test(part))
      targets.set(id, part);
  }
  return targets;
}

function relationshipId(element: Element, name: 'embed' | 'id') {
  return Array.from(element.attributes).find(
    (attr) => attr.localName === name && attr.namespaceURI?.endsWith('/relationships'),
  )?.value;
}

export function orderedPptxSlides(slides: string[], manifest?: string, rels?: string) {
  if (manifest && rels) {
    const available = new Set(slides);
    const targets = relationships(rels, presentation, 'slide');
    return Array.from(parseString(manifest).getElementsByTagNameNS('*', 'sldId'))
      .map((element) => targets.get(relationshipId(element, 'id') || ''))
      .filter((part): part is string => !!part && available.has(part));
  }
  return slides.sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
}

function imageMimeType(bytes: Buffer) {
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])))
    return 'image/png';
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg';
  if (/^GIF8[79]a$/.test(bytes.toString('ascii', 0, 6))) return 'image/gif';
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP')
    return 'image/webp';
}

/** Read only embedded picture parts. No relationships are fetched from external locations. */
export async function extractPptxImages(
  input: Buffer | string,
  { maxImages = 32, maxBytes = 12 * 1024 * 1024 }: { maxImages?: number; maxBytes?: number } = {},
) {
  const mediaSizes = new Map<string, number>();
  let xmlBytes = 0;
  let entries = 0;
  const parts = await readZipParts(input, (name, size) => {
    if (++entries > 32_768) throw new Error('PPTX has too many archive entries');
    if (name.startsWith('ppt/media/')) mediaSizes.set(name, size);
    if (
      !slidePart.test(name) &&
      !slideRels.test(name) &&
      name !== presentation &&
      name !== relationshipFile(presentation)
    )
      return false;
    xmlBytes += size;
    if (size > 8 * 1024 * 1024 || xmlBytes > 32 * 1024 * 1024)
      throw new Error('PPTX slide markup exceeds the decoding limit');
    return true;
  });

  const slides = orderedPptxSlides(
    [...parts.keys()].filter((name) => slidePart.test(name)),
    parts.get(presentation)?.toString(),
    parts.get(relationshipFile(presentation))?.toString(),
  );
  const selected: { part: string; slideNumber: number }[] = [];
  let omittedCount = 0;
  let outputBytes = 0;
  for (const [index, slide] of slides.entries()) {
    const rels = parts.get(relationshipFile(slide));
    if (!rels) continue;
    const targets = relationships(rels.toString(), slide, 'image');
    const seen = new Set<string>();
    const xml = parseString(parts.get(slide)!.toString());
    for (const blip of Array.from(xml.getElementsByTagNameNS('*', 'blip'))) {
      const id = relationshipId(blip, 'embed');
      const part = id && targets.get(id);
      if (!part || seen.has(part)) continue;
      seen.add(part);
      const size = mediaSizes.get(part);
      if (
        !size ||
        /\.(?:emf|wmf|svgz?|tiff?|bmp|ico|heic|avif)$/i.test(part) ||
        selected.length >= maxImages ||
        outputBytes + size > maxBytes
      ) {
        omittedCount++;
        continue;
      }
      selected.push({ part, slideNumber: index + 1 });
      outputBytes += size;
    }
  }

  const images: { data: Buffer; mimeType: string; slideNumber: number }[] = [];
  if (selected.length) {
    const wanted = new Set(selected.map(({ part }) => part));
    const media = await readZipParts(
      input,
      (name, size) => wanted.delete(name) && size === mediaSizes.get(name),
    );
    for (const { part, slideNumber } of selected) {
      const data = media.get(part);
      const mimeType = data && imageMimeType(data);
      if (data && mimeType) images.push({ data, mimeType, slideNumber });
      else omittedCount++;
    }
  }
  return { images, omittedCount };
}
