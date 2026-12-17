import type { EvaluationResult } from './types'

export const DEFAULT_BASE_URL = 'https://easy-flags.orangeember.com'
export const DEFAULT_TIMEOUT_MS = 3000
export const SMART_CONTEXT_GET_LIMIT_BYTES = 1024
const RETRY_BASE_DELAY_MS = 100
const MAX_GET_RETRIES = 2

export class HttpEvaluationError extends Error {
  constructor(
    readonly status: number,
    statusText: string
  ) {
    super(`HTTP ${status}: ${statusText}`)
  }
}

export class BackoffEvaluationError extends Error {
  constructor(readonly causeValue: unknown) {
    super('Evaluation failed after retries')
  }
}

export class EvaluationTimeoutError extends Error {}
export class RequestCancellationError extends Error {}

export interface RequestOptions {
  timeoutMs?: number
  signal?: AbortSignal
}

interface RequestConfig {
  baseUrl: string
  apiKey: string
  spaceId: number
  environmentId: number
  timeoutMs?: number
}

interface RequestData {
  input: string
  init: RequestInit
  useGet: boolean
}

interface AttemptContext {
  config: RequestConfig
  data: RequestData
  options: RequestOptions
  attempt: number
}

function trimTrailingSlashes(value: string): string {
  let result = value
  while (result.endsWith('/')) result = result.slice(0, -1)
  return result
}

export function resolveBaseUrl(configured: string | undefined): string {
  const trimmed = trimTrailingSlashes(configured ?? DEFAULT_BASE_URL)
  const withoutApiSuffix = trimmed.endsWith('/api') ? trimmed.slice(0, -4) : trimmed
  return trimTrailingSlashes(withoutApiSuffix)
}

export function buildEvaluateUrl(baseUrl: string, featureKey: string): string {
  return `${baseUrl}/api/features/${encodeURIComponent(featureKey)}/evaluate`
}

function utf8ByteLength(value: string): number {
  let bytes = 0
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code < 0x80) bytes += 1
    else if (code < 0x800) bytes += 2
    else if (code >= 0xd800 && code <= 0xdbff && index + 1 < value.length) {
      const next = value.charCodeAt(index + 1)
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4
        index += 1
      } else bytes += 3
    } else bytes += 3
  }
  return bytes
}

export function shouldUseGet(
  userId: string | undefined,
  context: Record<string, unknown> | undefined
): boolean {
  const payload = JSON.stringify({ user_id: userId, context })
  return utf8ByteLength(payload) <= SMART_CONTEXT_GET_LIMIT_BYTES
}

function signalAborted(signal?: AbortSignal): boolean {
  return signal?.aborted ?? false
}

async function fetchWithTimeout(
  input: string,
  init: RequestInit,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<Response> {
  if (signalAborted(signal)) throw new RequestCancellationError('Request cancelled')
  const controller = new AbortController()
  const state = { timedOut: false }
  let rejectAbort!: (error: Error) => void
  const aborted = new globalThis.Promise<never>((_resolve, reject) => {
    rejectAbort = reject
  })
  const abort = () => {
    rejectAbort(
      signalAborted(signal)
        ? new RequestCancellationError('Request cancelled')
        : new EvaluationTimeoutError('Request timed out')
    )
    controller.abort()
  }
  signal?.addEventListener('abort', abort, { once: true })
  const timer = setTimeout(
    () => {
      state.timedOut = true
      abort()
    },
    Math.max(0, timeoutMs)
  )
  try {
    return await Promise.race([fetch(input, { ...init, signal: controller.signal }), aborted])
  } catch (error) {
    if (signalAborted(signal)) throw new RequestCancellationError('Request cancelled')
    if (state.timedOut) throw new EvaluationTimeoutError('Request timed out')
    throw error
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', abort)
  }
}

async function waitForRetry(attempt: number, signal?: AbortSignal): Promise<void> {
  if (signalAborted(signal)) throw new RequestCancellationError('Request cancelled')
  const baseDelay = RETRY_BASE_DELAY_MS * 2 ** attempt
  const delay = baseDelay * (0.5 + Math.random() * 0.5)
  await new globalThis.Promise<void>((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', cancel)
    }
    const finish = () => {
      cleanup()
      resolve()
    }
    const cancel = () => {
      cleanup()
      reject(new RequestCancellationError('Request cancelled'))
    }
    const timer = setTimeout(finish, delay)
    signal?.addEventListener('abort', cancel, { once: true })
  })
}

function buildRequest(
  config: RequestConfig,
  featureKey: string,
  userId: string | undefined,
  context: Record<string, unknown> | undefined
): RequestData {
  const url = buildEvaluateUrl(config.baseUrl, featureKey)
  const useGet = shouldUseGet(userId, context)
  if (!useGet) {
    return {
      input: url,
      useGet,
      init: {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          space_id: config.spaceId,
          environment_id: config.environmentId,
          api_key: config.apiKey,
          user_id: userId,
          context
        })
      }
    }
  }
  const params = new URLSearchParams({
    space_id: String(config.spaceId),
    environment_id: String(config.environmentId),
    api_key: config.apiKey
  })
  if (userId !== undefined) params.set('user_id', userId)
  if (context !== undefined) params.set('context', JSON.stringify(context))
  return { input: `${url}?${params.toString()}`, init: { method: 'GET' }, useGet }
}

async function executeRequest<T>(context: AttemptContext): Promise<EvaluationResult<T>> {
  const { config, data, options } = context
  let response: Response
  try {
    response = await fetchWithTimeout(
      data.input,
      data.init,
      options.timeoutMs ?? config.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      options.signal
    )
  } catch (error) {
    if (error instanceof EvaluationTimeoutError || error instanceof RequestCancellationError) {
      throw error
    }
    return await retryOrThrow(error, context)
  }
  if (response.ok) return (await response.json()) as EvaluationResult<T>
  const error = new HttpEvaluationError(response.status, response.statusText)
  if (response.status >= 500) return await retryOrThrow(error, context)
  throw error
}

async function retryOrThrow<T>(
  error: unknown,
  context: AttemptContext
): Promise<EvaluationResult<T>> {
  if (context.data.useGet && context.attempt < MAX_GET_RETRIES) {
    await waitForRetry(context.attempt, context.options.signal)
    return await executeRequest({ ...context, attempt: context.attempt + 1 })
  }
  throw new BackoffEvaluationError(error)
}

export async function requestEvaluation<T>(
  config: RequestConfig,
  featureKey: string,
  options: { userId?: string; context?: Record<string, unknown> } & RequestOptions
): Promise<EvaluationResult<T>> {
  const data = buildRequest(config, featureKey, options.userId, options.context)
  return await executeRequest({ config, data, options, attempt: 0 })
}
