import { AIChatModelCard } from '../types/aiModel';

// https://api-docs.deepseek.com/api/list-models/
const deepseekFlashModel: AIChatModelCard = {
  abilities: {
    functionCall: true,
    reasoning: true,
    vision: true,
  },
  contextWindowTokens: 1_048_576,
  description: 'DeepSeek Flash supports text and image input with a 1M-token context window.',
  displayName: 'DeepSeek Flash',
  enabled: true,
  id: 'deepseek-flash',
  maxOutput: 393_216,
  type: 'chat',
};

// https://api-docs.deepseek.com/zh-cn/quick_start/pricing
const deepseekChatModels: AIChatModelCard[] = [
  deepseekFlashModel,
  {
    abilities: {
      functionCall: true,
      reasoning: true,
      vision: false,
    },
    contextWindowTokens: 1_048_576,
    description:
      'DeepSeek V4 Pro supports text input and reasoning. It does not support image input.',
    displayName: 'DeepSeek V4 Pro',
    enabled: true,
    id: 'deepseek-v4-pro',
    maxOutput: 393_216,
    type: 'chat',
  },
  // The official API routes these retired model IDs to the current Flash model.
  // https://api-docs.deepseek.com/updates/
  {
    ...deepseekFlashModel,
    displayName: 'DeepSeek V4 Flash (legacy alias)',
    enabled: false,
    id: 'deepseek-v4-flash',
  },
  {
    ...deepseekFlashModel,
    displayName: 'DeepSeek V4 Flash Vision Exp (legacy alias)',
    enabled: false,
    id: 'deepseek-v4-flash-vision-exp',
  },
  {
    abilities: {
      functionCall: true,
      structuredOutput: true,
    },
    contextWindowTokens: 131_072,
    description:
      'DeepSeek V3.2 is DeepSeek’s latest general model with a hybrid reasoning architecture and stronger agent capabilities.',
    displayName: 'DeepSeek V3.2 Exp',
    enabled: true,
    id: 'deepseek-chat',
    maxOutput: 8192,
    pricing: {
      currency: 'CNY',
      units: [
        { name: 'textInput_cacheRead', rate: 0.2, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 2, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 3, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    releasedAt: '2025-12-01',
    type: 'chat',
  },
  {
    abilities: {
      functionCall: true,
      reasoning: true,
    },
    contextWindowTokens: 131_072,
    description:
      'DeepSeek V3.2 thinking mode outputs a chain-of-thought before the final answer to improve accuracy.',
    displayName: 'DeepSeek V3.2 Exp Thinking',
    enabled: true,
    id: 'deepseek-reasoner',
    maxOutput: 65_536,
    pricing: {
      currency: 'CNY',
      units: [
        { name: 'textInput_cacheRead', rate: 0.2, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput', rate: 2, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 3, strategy: 'fixed', unit: 'millionTokens' },
      ],
    },
    releasedAt: '2025-12-01',
    type: 'chat',
  },
];

export const allModels = [...deepseekChatModels];

export default allModels;
