import type {
  DetailedEvaluationResult,
  EasyFlagsConfig,
  EasyFlagsEvent,
  EasyFlagsEventHandler,
  EasyFlagsLogHandler,
  EvaluationOptions,
  EvaluationResult,
  EvaluationSource
} from './types'
import {
  buildCacheKey,
  createCacheStore,
  createDisabledCache,
  DEFAULT_CACHE_TTL_MS,
  DEFAULT_MAX_STALE_MS
} from './cache'
import type { CacheStore } from './cache'
import {
  BackoffEvaluationError,
  DEFAULT_BASE_URL,
  EvaluationTimeoutError,
  requestEvaluation,
  resolveBaseUrl
} from './request'

const FAILURE_BACKOFF_MS = 2000

interface CallContext {
  featureKey: string
  cacheKey?: string
  startedAt: number
}

function schedulePrewarm(prewarm: () => void): void {
  if (typeof globalThis.requestIdleCallback === 'function') {
    globalThis.requestIdleCallback(prewarm)
  } else {
    setTimeout(prewarm, 0)
  }
}

function createClientCache(config: EasyFlagsConfig): CacheStore {
  return config.cache?.enabled === false
    ? createDisabledCache()
    : createCacheStore(config.maxCacheSize ?? config.cache?.maxCacheSize)
}

function readFailure(failures: Map<string, number>, cacheKey: string): number | undefined {
  return failures.get(cacheKey)
}

export class EasyFlagsClient {
  private readonly config: EasyFlagsConfig
  private readonly cache: CacheStore
  private readonly cacheTTL: number
  private readonly baseUrl: string
  private readonly inFlight = new Map<string, Promise<unknown>>()
  private readonly failures = new Map<string, number>()
  private readonly eventHandlers = new Set<EasyFlagsEventHandler>()

  constructor(config: EasyFlagsConfig) {
    this.config = { baseUrl: DEFAULT_BASE_URL, debug: false, ...config }
    this.baseUrl = resolveBaseUrl(this.config.baseUrl)
    this.cacheTTL = config.cache?.ttl ?? DEFAULT_CACHE_TTL_MS
    this.cache = createClientCache(config)
    if (config.prewarm !== undefined && config.prewarm.length > 0) {
      schedulePrewarm(() => {
        void this.prefetch(config.prewarm ?? [])
      })
    }
  }

  private resolveStaleTtl(featureKey: string, override?: number): number {
    const maxStale = Math.max(0, this.config.maxStale ?? DEFAULT_MAX_STALE_MS)
    const configured = this.config.cache?.staleTtl ?? this.config.staleTtl
    const configuredValue = typeof configured === 'object' ? configured[featureKey] : configured
    return Math.min(maxStale, Math.max(0, override ?? configuredValue ?? maxStale))
  }

  private hasFailure(cacheKey: string | undefined): boolean {
    if (cacheKey === undefined) return false
    const expiresAt = readFailure(this.failures, cacheKey)
    if (expiresAt === undefined) return false
    if (expiresAt <= Date.now()) {
      this.failures.delete(cacheKey)
      return false
    }
    return true
  }

  private writeLog(level: 'debug' | 'error', args: unknown[]): boolean {
    try {
      if (typeof this.config.logger === 'function') this.config.logger('[EasyFlags]', ...args)
      else if (this.config.logger !== undefined) this.config.logger[level]?.('[EasyFlags]', ...args)
      else if (this.config.debug) console.log('[EasyFlags]', ...args)
      return true
    } catch {
      return false
    }
  }

  private readonly log: EasyFlagsLogHandler = (...args) => {
    this.writeLog('debug', args)
  }

  private readonly logError: EasyFlagsLogHandler = (...args) => {
    this.writeLog('error', args)
  }

  private emitEvent(event: EasyFlagsEvent): void {
    for (const handler of this.eventHandlers) {
      try {
        handler(event)
      } catch (error) {
        this.logError('Event handler error:', error)
      }
    }
  }

  private emitError(context: CallContext): void {
    this.emitEvent({
      type: 'error',
      featureKey: context.featureKey,
      durationMs: Date.now() - context.startedAt
    })
  }

  private complete<T>(
    featureKey: string,
    value: T,
    source: EvaluationSource,
    startedAt: number
  ): DetailedEvaluationResult<T> {
    this.emitEvent({ type: 'evaluate', featureKey, durationMs: Date.now() - startedAt })
    return { value, source }
  }

  private failureResult<T>(context: CallContext, defaultValue: T): DetailedEvaluationResult<T> {
    this.emitError(context)
    return this.complete(context.featureKey, defaultValue, 'error', context.startedAt)
  }

  private createContext(featureKey: string, options: EvaluationOptions): CallContext {
    const startedAt = Date.now()
    let cacheKey: string | undefined
    try {
      cacheKey = buildCacheKey(options.userId, options.context, featureKey)
    } catch (error) {
      this.logError('Cache key error:', error)
    }
    return { featureKey, cacheKey, startedAt }
  }

  private storeValue(
    featureKey: string,
    options: EvaluationOptions,
    cacheKey: string | undefined,
    value: unknown
  ): void {
    if (cacheKey !== undefined) {
      this.cache.set(
        cacheKey,
        value,
        this.cacheTTL,
        this.resolveStaleTtl(featureKey, options.staleTtl)
      )
    }
  }

  onEvent = (handler: EasyFlagsEventHandler): (() => void) => {
    this.eventHandlers.add(handler)
    return () => {
      this.eventHandlers.delete(handler)
    }
  }

  prefetch = (keys: string[]): Promise<void> =>
    Promise.all(keys.map((key) => this.evaluateDetailed(key, { defaultValue: undefined }))).then(
      () => undefined
    )

  private getRequest<T>(
    featureKey: string,
    options: EvaluationOptions,
    cacheKey: string | undefined
  ): Promise<EvaluationResult<T>> {
    if (cacheKey !== undefined) {
      const existing = this.inFlight.get(cacheKey) as Promise<EvaluationResult<T>> | undefined
      if (existing !== undefined) return existing
    }
    const request = requestEvaluation<T>(
      {
        baseUrl: this.baseUrl,
        apiKey: this.config.apiKey,
        spaceId: this.config.spaceId,
        environmentId: this.config.environmentId,
        timeoutMs: this.config.timeoutMs
      },
      featureKey,
      options
    ).catch((error: unknown) => {
      if (
        cacheKey !== undefined &&
        (error instanceof BackoffEvaluationError || error instanceof EvaluationTimeoutError)
      ) {
        this.failures.set(cacheKey, Date.now() + FAILURE_BACKOFF_MS)
      }
      throw error
    })
    if (cacheKey !== undefined) {
      this.inFlight.set(cacheKey, request)
      const cleanup = () => {
        if (this.inFlight.get(cacheKey) === request) this.inFlight.delete(cacheKey)
      }
      void request.then(cleanup, cleanup)
    }
    return request
  }

  private refresh(featureKey: string, options: EvaluationOptions, cacheKey: string): void {
    if (this.hasFailure(cacheKey)) return
    const startedAt = Date.now()
    void this.getRequest(featureKey, options, cacheKey)
      .then((result) => {
        if (!result.error && result.value !== null && result.value !== undefined) {
          this.storeValue(featureKey, options, cacheKey, result.value)
          this.emitEvent({ type: 'refresh', featureKey, durationMs: Date.now() - startedAt })
        } else if (result.error) {
          this.emitError({ featureKey, startedAt })
        }
      })
      .catch((error: unknown) => {
        this.logError('Background refresh error:', error)
        this.emitError({ featureKey, startedAt })
      })
  }

  private readCached<T>(
    context: CallContext,
    options: EvaluationOptions<T>
  ): DetailedEvaluationResult<T> | undefined {
    const { cacheKey, featureKey, startedAt } = context
    if (cacheKey === undefined) return undefined
    const entry = this.cache.getEntry(cacheKey)
    if (entry === undefined) return undefined
    const stale = entry.expiresAt <= Date.now()
    this.log(`Cache hit for ${featureKey}`)
    this.emitEvent({ type: 'cache_hit', featureKey, durationMs: Date.now() - startedAt })
    if (stale) this.refresh(featureKey, options, cacheKey)
    return this.complete(featureKey, entry.value as T, stale ? 'stale' : 'cache', startedAt)
  }

  private completeNetwork<T>(
    context: CallContext,
    options: EvaluationOptions<T>,
    result: EvaluationResult<T>
  ): DetailedEvaluationResult<T> {
    const { featureKey, cacheKey, startedAt } = context
    if (result.error) {
      this.logError(`Evaluation error: ${result.error}`)
      this.emitError(context)
      return this.complete(featureKey, options.defaultValue, 'default', startedAt)
    }
    if (result.value === null || result.value === undefined) {
      this.log(`Evaluation returned no value for ${featureKey}`)
      return this.complete(featureKey, options.defaultValue, 'default', startedAt)
    }
    this.storeValue(featureKey, options, cacheKey, result.value)
    return this.complete(featureKey, result.value, 'network', startedAt)
  }

  async evaluate<T>(featureKey: string, options: EvaluationOptions<T>): Promise<T> {
    return (await this.evaluateDetailed(featureKey, options)).value
  }

  async evaluateDetailed<T>(
    featureKey: string,
    options: EvaluationOptions<T>
  ): Promise<DetailedEvaluationResult<T>> {
    const context = this.createContext(featureKey, options)
    try {
      const cached = this.readCached(context, options)
      if (cached !== undefined) return cached
      if (this.hasFailure(context.cacheKey)) {
        return this.failureResult(context, options.defaultValue)
      }
      const result = await this.getRequest<T>(featureKey, options, context.cacheKey)
      return this.completeNetwork(context, options, result)
    } catch (error) {
      this.logError('Evaluation error:', error)
      return this.failureResult(context, options.defaultValue)
    }
  }

  evaluateAll = async <T extends Record<string, unknown>>(
    flags: Record<keyof T, string>,
    options: EvaluationOptions<T[keyof T]> & { keys: Array<keyof T> }
  ): Promise<Partial<T>> => {
    const { userId, context, defaultValue, keys, staleTtl, timeoutMs, signal } = options
    const evaluations = keys.map((key) =>
      this.evaluate(flags[key], { userId, context, defaultValue, staleTtl, timeoutMs, signal })
    )
    const resultsArray = await Promise.all(evaluations)
    const resultPairs = keys.map(
      (key, index) => [key, resultsArray[index]] as [keyof T, T[keyof T]]
    )
    return Object.fromEntries(resultPairs) as Partial<T>
  }

  clearCache = () => {
    this.cache.clear()
    this.failures.clear()
  }
}

export { buildCacheKey, createCacheStore, DEFAULT_CACHE_TTL_MS, DEFAULT_BASE_URL, resolveBaseUrl }
export { buildEvaluateUrl, shouldUseGet, SMART_CONTEXT_GET_LIMIT_BYTES } from './request'
export type { CacheStore } from './cache'
export type { CacheEntry } from './types'
