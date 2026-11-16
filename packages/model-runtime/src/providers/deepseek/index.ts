import { ModelProvider } from 'model-bank';

import {
  type OpenAICompatibleFactoryOptions,
  createOpenAICompatibleRuntime,
} from '../../core/openaiCompatibleFactory';
import { MODEL_LIST_CONFIGS, processModelList } from '../../utils/modelParse';

export interface DeepSeekModelCard {
  context_window?: number;
  id: string;
  input_modalities?: string[];
  max_output_tokens?: number;
  name?: string;
}

export const params = {
  baseURL: 'https://api.deepseek.com/v1',
  chatCompletion: {
    handlePayload: (payload) => {
      // Transform reasoning object to reasoning_content string for multi-turn conversations
      const messages = payload.messages.map((message: any) => {
        // Only transform if message has reasoning.content
        if (message.reasoning?.content) {
          const { reasoning, ...rest } = message;
          return {
            ...rest,
            reasoning_content: reasoning.content,
          };
        }
        // If message has reasoning but no content, remove reasoning field entirely
        delete message.reasoning;
        return message;
      });

      return {
        ...payload,
        messages,
        stream: payload.stream ?? true,
      } as any;
    },
  },
  debug: {
    chatCompletion: () => process.env.DEBUG_DEEPSEEK_CHAT_COMPLETION === '1',
  },
  // Deepseek don't support json format well
  // use Tools calling to simulate
  generateObject: {
    useToolsCalling: true,
  },
  models: async ({ client }) => {
    const modelsPage = (await client.models.list()) as any;
    const modelList: DeepSeekModelCard[] = modelsPage.data;

    // Prefer the API's capabilities over local defaults, including explicit text-only input.
    // Older endpoints may only return IDs; processModelList falls back to the model bank.
    return processModelList(
      modelList.map((model) => ({
        ...model,
        ...(model.context_window !== undefined && { contextWindowTokens: model.context_window }),
        ...(model.name !== undefined && { displayName: model.name }),
        ...(model.max_output_tokens !== undefined && { maxOutput: model.max_output_tokens }),
        ...(model.input_modalities !== undefined && {
          vision: model.input_modalities.includes('image'),
        }),
      })),
      MODEL_LIST_CONFIGS.deepseek,
      'deepseek',
    );
  },
  provider: ModelProvider.DeepSeek,
} satisfies OpenAICompatibleFactoryOptions;

export const LobeDeepSeekAI = createOpenAICompatibleRuntime(params);
