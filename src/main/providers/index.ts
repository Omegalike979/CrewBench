import type { ModelProfile } from '@shared/types'
import { AnthropicClient } from './anthropic'
import { OpenAICompatClient } from './openai'
import { OpenAIResponsesClient } from './openaiResponses'
import type { LLMClient } from './types'

export function createClient(profile: ModelProfile, apiKey: string): LLMClient {
  if (profile.provider === 'anthropic') return new AnthropicClient(profile, apiKey)
  return profile.openaiApi === 'responses' ? new OpenAIResponsesClient(profile, apiKey) : new OpenAICompatClient(profile, apiKey)
}

export * from './types'
