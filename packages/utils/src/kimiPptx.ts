import type { ChatFileItem } from '@lobechat/types';

export const isKimiPptxModel = (provider: string, model: string) =>
  provider === 'kimi' && (model === 'k3.1-pro' || model === 'k3.1-pro-highspeed');

export const getAttachedPptxIds = (files?: ChatFileItem[] | null): string[] => {
  const ids = new Set<string>();
  for (const file of files ?? []) {
    if (typeof file?.id !== 'string' || !file.id) continue;
    if (
      file.fileType ===
        'application/vnd.openxmlformats-officedocument.presentationml.presentation' ||
      file.name?.toLowerCase().endsWith('.pptx')
    ) {
      ids.add(file.id);
    }
  }
  return [...ids];
};

export const stripPptxAttachmentIds = <T extends object>(message: T): T => {
  if (!('attachedPptxIds' in message)) return message;
  const clean = { ...message };
  delete clean.attachedPptxIds;
  return clean;
};
