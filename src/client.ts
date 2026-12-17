import type {
  EasyFlagsConfig,
  CacheOptions,
  EvaluationOptions,
  EvaluationResult,
  CacheEntry
} from './types'

type CacheValue = unknown

interface CacheStore {
  get: (key: string) => CacheValue
  set: (key: string, value: CacheValue, ttl: number) => void
  delete: (key: string) => void
  clear: () => void
}

const DEFAULT_BASE_URL = 'https://easy-flags.orangeember.com'
const DEFAULT_CACHE_TTL_MS = 30000
const SMART_CONTEXT_GET_LIMIT_BYTES = 1024

function createCacheStore(): CacheStore {
  const store = new Map<string, CacheEntry<CacheValue>>()

  return {
    get(key: string) {
      const entry = store.get(key)
      if (entry === undefined) {
        return undefined
      }
      if (entry.expiresAt <= Date.now()) {
        store.delete(key)
        return undefined
      }
      return entry.value
    },
    set(key: string, value: CacheValue, ttl: number) {
      store.set(key, { value, expiresAt: Date.now() + ttl })
    },
    delete(key: string) {
      store.delete(key)
    },
    clear() {
      store.clear()
    }
  }
}

function buildCacheKey(
  userId: string | undefined,
  context: Record<string, unknown> | undefined,
  featureKey: string
): string {
  const ctx = context ? JSON.stringify(context) : ''
  return `${featureKey}:${userId ?? ''}:${ctx}`
}

function createDisabledCache(): CacheStore {
  const noop = () => undefined
  return {
    get() {
      return undefined
    },
    set: noop,
    delete: noop,
    clear: noop
  }
}

function trimTrailingSlashes(value: string): string {
  let result = value
  while (result.endsWith('/')) {
    result = result.slice(0, -1)
  }
  return result
}

function resolveBaseUrl(configured: string | undefined): string {
  const trimmed = trimTrailingSlashes(configured ?? DEFAULT_BASE_URL)
  const withoutApiSuffix = trimmed.endsWith('/api') ? trimmed.slice(0, -4) : trimmed
  return trimTrailingSlashes(withoutApiSuffix)
}

function buildEvaluateUrl(baseUrl: string, featureKey: string): string {
  return `${baseUrl}/api/features/${encodeURIComponent(featureKey)}/evaluate`
}

function utf8ByteLength(value: string): number {
  let bytes = 0
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code < 0x80) {
      bytes += 1
    } else if (code < 0x800) {
      bytes += 2
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < value.length) {
      const next = value.charCodeAt(i + 1)
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4
        i += 1
      } else {
        bytes += 3
      }
    } else {
      bytes += 3
    }
  }
  return bytes
}

function shouldUseGet(
  userId: string | undefined,
  context: Record<string, unknown> | undefined
): boolean {
  const payload = JSON.stringify({ user_id: userId, context })
  return utf8ByteLength(payload) <= SMART_CONTEXT_GET_LIMIT_BYTES
}

export class EasyFlagsClient {
  private readonly config: EasyFlagsConfig
  private readonly cache: CacheStore
  private readonly cacheTTL: number
  private readonly baseUrl: string

  constructor(config: EasyFlagsConfig) {
    this.config = {
      baseUrl: DEFAULT_BASE_URL,
      debug: false,
      ...config
    }
    this.baseUrl = resolveBaseUrl(this.config.baseUrl)

    const cacheOptions: CacheOptions = { enabled: true, ttl: DEFAULT_CACHE_TTL_MS }
    this.cacheTTL = config.cache?.ttl ?? cacheOptions.ttl ?? DEFAULT_CACHE_TTL_MS
    this.cache = config.cache?.enabled === false ? createDisabledCache() : createCacheStore()
  }

  private readonly log = (...args: unknown[]) => {
    if (this.config.debug) {
      console.log('[EasyFlags]', ...args)
    }
  }

  private async evaluateRequest<T>(
    featureKey: string,
    userId: string | undefined,
    context: Record<string, unknown> | undefined
  ): Promise<EvaluationResult<T>> {
    const url = buildEvaluateUrl(this.baseUrl, featureKey)
    let response: Response
    if (shouldUseGet(userId, context)) {
      const params = new URLSearchParams({
        space_id: String(this.config.spaceId),
        environment_id: String(this.config.environmentId),
        api_key: this.config.apiKey
      })
      if (userId !== undefined) {
        params.set('user_id', userId)
      }
      if (context !== undefined) {
        params.set('context', JSON.stringify(context))
      }
      response = await fetch(`${url}?${params.toString()}`, { method: 'GET' })
    } else {
      const postBody: Record<string, unknown> = {
        space_id: this.config.spaceId,
        environment_id: this.config.environmentId,
        api_key: this.config.apiKey
      }
      if (userId === undefined) {
        postBody.user_id = undefined
      } else {
        postBody.user_id = userId
      }
      if (context === undefined) {
        postBody.context = undefined
      } else {
        postBody.context = context
      }
      response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(postBody)
      })
    }
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${response.statusText}`)
    }
    return (await response.json()) as EvaluationResult<T>
  }

  async evaluate<T>(featureKey: string, options: EvaluationOptions<T>): Promise<T> {
    const cacheKey = buildCacheKey(options.userId, options.context, featureKey)
    const cached = this.cache.get(cacheKey) as T | undefined
    if (cached !== undefined) {
      this.log(`Cache hit for ${featureKey}`)
      return cached
    }

    try {
      const result = await this.evaluateRequest<T>(featureKey, options.userId, options.context)

      if (result.error) {
        this.log(`Evaluation error: ${result.error}`)
        return options.defaultValue
      }

      if (result.value === null || result.value === undefined) {
        this.log(`Evaluation returned no value for ${featureKey}`)
        return options.defaultValue
      }

      this.cache.set(cacheKey, result.value, this.cacheTTL)
      return result.value
    } catch (error) {
      this.log('Evaluation error:', error)
      return options.defaultValue
    }
  }

  evaluateAll = async <T extends Record<string, unknown>>(
    flags: Record<keyof T, string>,
    options: EvaluationOptions<T[keyof T]> & { keys: Array<keyof T> }
  ): Promise<Partial<T>> => {
    const { userId, context, defaultValue, keys } = options

    const evaluations = keys.map((key) =>
      this.evaluate(flags[key], {
        userId,
        context,
        defaultValue
      })
    )

    const resultsArray = await Promise.all(evaluations)
    const resultPairs = keys.map((k, idx) => [k, resultsArray[idx]] as [keyof T, T[keyof T]])
    const results = Object.fromEntries(resultPairs) as Partial<T>

    return results
  }

  clearCache = () => {
    this.cache.clear()
  }
}

export {
  createCacheStore,
  buildCacheKey,
  resolveBaseUrl,
  buildEvaluateUrl,
  shouldUseGet,
  SMART_CONTEXT_GET_LIMIT_BYTES,
  DEFAULT_BASE_URL,
  DEFAULT_CACHE_TTL_MS
}
export type { CacheStore, CacheEntry }
