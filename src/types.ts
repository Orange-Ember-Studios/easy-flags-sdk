export interface EasyFlagsConfig {
  apiKey: string
  spaceId: number
  environmentId: number
  baseUrl?: string
  debug?: boolean
  cache?: CacheOptions
}

export interface CacheOptions {
  enabled?: boolean
  ttl?: number
}

export interface EvaluationOptions<T = unknown> {
  userId?: string
  context?: Record<string, unknown>
  defaultValue: T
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
}
