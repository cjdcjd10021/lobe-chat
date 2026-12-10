import {
  AGENT_RUNTIME_ERROR_SET,
  type ChatCompletionErrorPayload,
  type ModelRuntime,
} from '@lobechat/model-runtime';
import { ChatErrorType } from '@lobechat/types';
import { isKimiPptxModel, stripPptxAttachmentIds } from '@lobechat/utils/kimiPptx';

import { checkAuth } from '@/app/(backend)/middleware/auth';
import { AiModelModel } from '@/database/models/aiModel';
import { createTraceOptions, initModelRuntimeFromDB } from '@/server/modules/ModelRuntime';
import { FileService } from '@/server/services/file';
import { type ChatStreamPayload } from '@/types/openai/chat';
import { createErrorResponse } from '@/utils/errorResponse';
import { getTracePayload } from '@/utils/trace';

import { inlineDeepSeekImages } from './deepseekImages';
import { inlineImageUrls } from './inlineImages';

// If user don't use fluid compute, will build  failed
// this enforce user to enable fluid compute
export const maxDuration = 300;

export const POST = checkAuth(
  async (req: Request, { params, userId, verifiedUserId, serverDB, createRuntime, jwtPayload }) => {
    const provider = (await params)!.provider!;

    try {
      // ============  1. init chat model   ============ //
      let modelRuntime: ModelRuntime;
      if (createRuntime) {
        // Legacy support for custom runtime creation
        modelRuntime = createRuntime(jwtPayload);
      } else {
        // Read user's provider config from database
        modelRuntime = await initModelRuntimeFromDB(serverDB, userId, provider);
      }

      // ============  2. create chat completion   ============ //

      const data = (await req.json()) as ChatStreamPayload;

      if (data.messages?.some((message) => 'attachedPptxIds' in message)) {
        const canReadSlides =
          verifiedUserId && verifiedUserId === userId && !createRuntime &&
          isKimiPptxModel(provider, data.model);
        const cards = canReadSlides
          ? await new AiModelModel(serverDB, verifiedUserId).getModelListByProviderId(provider)
          : [];
        if (cards.some((card) => card.id === data.model && card.abilities?.vision === true)) {
          const { resolveKimiPptxAttachments } =
            await import('@/server/services/file/resolveKimiPptxAttachments');
          data.messages = await resolveKimiPptxAttachments(data.messages, serverDB, userId);
        } else {
          data.messages = data.messages.map(stripPptxAttachmentIds);
        }
      }

      // Kimi Code only accepts base64-encoded images, inline remote URLs first
      if (provider === 'kimi' && data.messages) {
        data.messages = await inlineImageUrls(data.messages, new FileService(serverDB, userId));
      }

      // DeepSeek can fail to download valid signed R2 URLs. Send the image bytes instead.
      if (provider === 'deepseek' && data.messages) {
        data.messages = await inlineDeepSeekImages(data.messages, req.signal);
      }

      const tracePayload = getTracePayload(req);

      let traceOptions = {};
      // If user enable trace
      if (tracePayload?.enabled) {
        traceOptions = createTraceOptions(data, { provider, trace: tracePayload });
      }

      return await modelRuntime.chat(data, {
        user: userId,
        ...traceOptions,
        signal: req.signal,
      });
    } catch (e) {
      const {
        errorType = ChatErrorType.InternalServerError,
        error: errorContent,
        ...res
      } = e as ChatCompletionErrorPayload;

      const error = errorContent || e;

      const logMethod = AGENT_RUNTIME_ERROR_SET.has(errorType as string) ? 'warn' : 'error';
      // track the error at server side
      console[logMethod](`Route: [${provider}] ${errorType}:`, error);

      return createErrorResponse(errorType, { error, ...res, provider });
    }
  },
);
