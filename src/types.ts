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

export interface EvaluationResult<T = unknown> {
  value: T
  matched: boolean
  reason?: string
  error?: string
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
