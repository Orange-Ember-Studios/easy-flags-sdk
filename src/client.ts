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

function createCacheStore(): CacheStore {
  const store = new Map<string, CacheEntry<CacheValue>>()

  return {
    get(key: string) {
      const entry = store.get(key)
      if (entry === undefined) {
        return undefined
      }
      if (entry.expiresAt < Date.now()) {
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
  const noop = () => {
    // no-op: caching disabled
  }
  return {
    get() {
      return undefined
    },
    set: noop,
    delete: noop,
    clear: noop
  }
}

export class EasyFlagsClient {
  private readonly config: EasyFlagsConfig
  private readonly cache: CacheStore
  private readonly cacheTTL: number

  constructor(config: EasyFlagsConfig) {
    this.config = {
      baseUrl: 'https://easy-flags.orangeember.com/api',
      debug: false,
      ...config
    }

    const cacheOptions: CacheOptions = { enabled: true, ttl: 30000 }
    this.cacheTTL = config.cache?.ttl ?? cacheOptions.ttl ?? 30000
    this.cache = config.cache?.enabled === false ? createDisabledCache() : createCacheStore()
  }

  private readonly log = (...args: unknown[]) => {
    if (this.config.debug) {
      console.log('[EasyFlags]', ...args)
    }
  }

  private async fetchWithAuth<T>(endpoint: string, body?: unknown): Promise<T> {
    const fetchOptions: RequestInit = {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        space_id: this.config.spaceId,
        environment_id: this.config.environmentId,
        api_key: this.config.apiKey,
        ...(body as object)
      })
    }

    const url = `${this.config.baseUrl}${endpoint}`
    const response = await fetch(url, fetchOptions)
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${response.statusText}`)
    }

    return (await response.json()) as T
  }

  async evaluate<T>(featureKey: string, options: EvaluationOptions<T>): Promise<T> {
    const cacheKey = buildCacheKey(options.userId, options.context, featureKey)
    const cached = this.cache.get(cacheKey) as T | undefined
    if (cached !== undefined) {
      this.log(`Cache hit for ${featureKey}`)
      return cached
    }

    try {
      const result = await this.fetchWithAuth<EvaluationResult<T>>(
        `/api/features/${featureKey}/evaluate`,
        {
          user_id: options.userId,
          context: options.context
        }
      )

      if (result.error) {
        this.log(`Evaluation error: ${result.error}`)
        return options.defaultValue
      }

      this.cache.set(cacheKey, result.value, this.cacheTTL)
      return result.value ?? options.defaultValue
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

export { createCacheStore, buildCacheKey }
export type { CacheStore, CacheEntry }
