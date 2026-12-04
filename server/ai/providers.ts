/**
 * Provider-independent AI layer.
 *
 * Every cloud/local provider is reduced to one of two wire formats:
 *  - "openai":  OpenAI-compatible chat completions (Groq, OpenRouter, Gemini
 *              compat endpoint, OpenAI, Ollama, llama.cpp server)
 *  - "anthropic": Anthropic Messages API
 *
 * Adding a provider is a preset entry, not new plumbing. Keys are resolved
 * externally (env or encrypted vault) and never logged.
 */
import { envKey, envKeyName } from '../lib/secrets.ts'

export type WireKind = 'openai' | 'anthropic'

export interface ProviderPreset {
  id: string
  name: string
  kind: WireKind
  baseUrl: string
  defaultModel: string
  keyRequired: boolean
  local: boolean
  freeTier: boolean
  docsUrl: string
}

export const PROVIDERS: ProviderPreset[] = [
  {
    id: 'groq',
    name: 'Groq',
    kind: 'openai',
    baseUrl: 'https://api.groq.com/openai/v1',
    defaultModel: 'llama-3.3-70b-versatile',
    keyRequired: true,
    local: false,
    freeTier: true,
    docsUrl: 'https://console.groq.com/keys',
  },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    kind: 'openai',
    baseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'meta-llama/llama-3.3-70b-instruct:free',
    keyRequired: true,
    local: false,
    freeTier: true,
    docsUrl: 'https://openrouter.ai/keys',
  },
  {
    id: 'gemini',
    name: 'Google Gemini',
    kind: 'openai',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    defaultModel: 'gemini-2.0-flash',
    keyRequired: true,
    local: false,
    freeTier: true,
    docsUrl: 'https://aistudio.google.com/apikey',
  },
  {
    id: 'openai',
    name: 'OpenAI',
    kind: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o-mini',
    keyRequired: true,
    local: false,
    freeTier: false,
    docsUrl: 'https://platform.openai.com/api-keys',
  },
  {
    id: 'anthropic',
    name: 'Anthropic',
    kind: 'anthropic',
    baseUrl: 'https://api.anthropic.com/v1',
    defaultModel: 'claude-3-5-haiku-latest',
    keyRequired: true,
    local: false,
    freeTier: false,
    docsUrl: 'https://console.anthropic.com/settings/keys',
  },
  {
    id: 'ollama',
    name: 'Ollama (local)',
    kind: 'openai',
    baseUrl: 'http://127.0.0.1:11434/v1',
    defaultModel: 'llama3.2',
    keyRequired: false,
    local: true,
    freeTier: true,
    docsUrl: 'https://ollama.com',
  },
  {
    id: 'llamacpp',
    name: 'llama.cpp server (local)',
    kind: 'openai',
    baseUrl: 'http://127.0.0.1:8080/v1',
    defaultModel: 'local-model',
    keyRequired: false,
    local: true,
    freeTier: true,
    docsUrl: 'https://github.com/ggml-org/llama.cpp',
  },
]

export function getProvider(id: string): ProviderPreset | undefined {
  return PROVIDERS.find((p) => p.id === id)
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant'
  content: string
}

export interface ResolvedAIConfig {
  preset: ProviderPreset
  model: string
  apiKey: string | null
  keySource: 'env' | 'vault' | 'none'
}

const REQUEST_TIMEOUT_MS = 90_000

async function providerError(res: Response): Promise<Error> {
  let detail = ''
  try {
    const text = await res.text()
    detail = text.slice(0, 300)
  } catch {
    /* ignore */
  }
  if (res.status === 401 || res.status === 403) {
    return new Error(`Authentication failed (${res.status}). Check the API key. ${detail}`)
  }
  if (res.status === 429) {
    return new Error(`The provider is rate-limiting requests (429). Try again shortly. ${detail}`)
  }
  return new Error(`Provider request failed (${res.status}). ${detail}`)
}

export async function aiChat(
  cfg: ResolvedAIConfig,
  messages: ChatMessage[],
  opts: { maxTokens?: number; temperature?: number } = {},
): Promise<string> {
  const { preset, model, apiKey } = cfg
  const maxTokens = opts.maxTokens ?? 2000
  const temperature = opts.temperature ?? 0.4

  if (preset.keyRequired && !apiKey) {
    throw new Error(`No API key configured for ${preset.name}. Add one in AI Settings.`)
  }

  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (apiKey) headers.authorization = `Bearer ${apiKey}`

  let url: string
  let body: Record<string, unknown>

  if (preset.kind === 'openai') {
    url = `${preset.baseUrl}/chat/completions`
    body = { model, messages, temperature, max_tokens: maxTokens }
  } else {
    url = `${preset.baseUrl}/messages`
    headers['anthropic-version'] = '2023-06-01'
    if (apiKey) {
      headers['x-api-key'] = apiKey
      delete headers.authorization
    }
    const system = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n')
    const rest = messages.filter((m) => m.role !== 'system').map((m) => ({ role: m.role, content: m.content }))
    body = {
      model,
      max_tokens: maxTokens,
      temperature,
      ...(system ? { system } : {}),
      messages: rest,
    }
  }

  let res: Response
  try {
    res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    if (msg.toLowerCase().includes('timeout') || msg.toLowerCase().includes('aborted')) {
      throw new Error(`The ${preset.name} request timed out after ${REQUEST_TIMEOUT_MS / 1000}s.`)
    }
    throw new Error(`Could not reach ${preset.name} at ${preset.baseUrl}. ${msg}`)
  }
  if (!res.ok) throw await providerError(res)

  const data = (await res.json()) as Record<string, unknown>
  if (preset.kind === 'openai') {
    const choices = data.choices as { message?: { content?: string } }[] | undefined
    const content = choices?.[0]?.message?.content
    if (typeof content !== 'string') throw new Error(`${preset.name} returned an unexpected response.`)
    return content
  }
  const content = data.content as { type: string; text?: string }[] | undefined
  const text = content?.find((c) => c.type === 'text')?.text
  if (typeof text !== 'string') throw new Error(`${preset.name} returned an unexpected response.`)
  return text
}

export async function aiListModels(cfg: ResolvedAIConfig): Promise<string[]> {
  const { preset, apiKey } = cfg
  if (preset.keyRequired && !apiKey) {
    return [preset.defaultModel]
  }
  const headers: Record<string, string> = {}
  if (preset.kind === 'openai') {
    if (apiKey) headers.authorization = `Bearer ${apiKey}`
  } else {
    headers['anthropic-version'] = '2023-06-01'
    if (apiKey) headers['x-api-key'] = apiKey
  }

  try {
    const res = await fetch(`${preset.baseUrl}/models`, {
      headers,
      signal: AbortSignal.timeout(20_000),
    })
    if (!res.ok) return [preset.defaultModel]
    const data = (await res.json()) as { data?: { id?: string; name?: string }[] }
    const ids = (data.data ?? [])
      .map((m) => m.id ?? m.name)
      .filter((v): v is string => typeof v === 'string' && v.length > 0)
    if (ids.length === 0) return [preset.defaultModel]
    return [...new Set(ids)].sort().slice(0, 120)
  } catch {
    // Listing models is convenience only — fall back to the preset default.
    return [preset.defaultModel]
  }
}

/** Resolved config from DB is assembled by routes/ai.ts; export env helpers there too. */
export { envKey, envKeyName }
