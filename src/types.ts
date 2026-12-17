export type EasyFlagsLogHandler = (...args: unknown[]) => void

export interface EasyFlagsLogger {
  debug?: EasyFlagsLogHandler
  info?: EasyFlagsLogHandler
  warn?: EasyFlagsLogHandler
  error?: EasyFlagsLogHandler
}

export interface EasyFlagsEvent {
  type: 'evaluate' | 'cache_hit' | 'error' | 'refresh'
  featureKey: string
  durationMs?: number
}

export type EasyFlagsEventHandler = (event: EasyFlagsEvent) => void

export type EvaluationSource = 'network' | 'cache' | 'stale' | 'default' | 'error'

export interface DetailedEvaluationResult<T> {
  value: T
  source: EvaluationSource
}

export interface EasyFlagsConfig {
  apiKey: string
  spaceId: number
  environmentId: number
  baseUrl?: string
  debug?: boolean
  cache?: CacheOptions
  staleTtl?: number | Record<string, number>
  maxStale?: number
  maxCacheSize?: number
  timeoutMs?: number
  prewarm?: string[]
  logger?: EasyFlagsLogger | EasyFlagsLogHandler
}

export interface CacheOptions {
  enabled?: boolean
  ttl?: number
  staleTtl?: number | Record<string, number>
  maxCacheSize?: number
}

export interface EvaluationOptions<T = unknown> {
  userId?: string
  context?: Record<string, unknown>
  defaultValue: T
  staleTtl?: number
  timeoutMs?: number
  signal?: AbortSignal
}

export interface RateLimitInfo {
  remaining: number
  limit: number
}

export interface EvaluationResult<T = unknown> {
  feature_key: string
  value: T | null
  evaluation_time_ms: number
  environment: number
  tracked: boolean
  error?: string
  rate_limit?: RateLimitInfo
}

export interface BatchEvaluationOptions {
  userId?: string
  context?: Record<string, unknown>
}

export interface BatchEvaluationResult {
  feature_key: string
  value: unknown
  error?: string
}

export interface CacheEntry<T> {
  value: T
  expiresAt: number
  staleExpiresAt?: number
}
