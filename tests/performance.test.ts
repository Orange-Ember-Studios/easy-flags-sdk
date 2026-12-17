import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EasyFlagsClient, buildCacheKey } from '../src/client'

const config = {
  apiKey: 'test-key',
  spaceId: 1,
  environmentId: 1
}

function response(value: unknown, init: { status?: number; error?: string } = {}): Response {
  const status = init.status ?? 200
  return new Response(
    JSON.stringify({
      feature_key: 'flag',
      value,
      evaluation_time_ms: 1,
      environment: 1,
      tracked: true,
      error: init.error
    }),
    { status, statusText: status === 200 ? 'OK' : 'Error' }
  )
}

function deferred<T>(): {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (reason: unknown) => void
} {
  let resolvePromise!: (value: T) => void
  let rejectPromise!: (reason: unknown) => void
  const promise = new globalThis.Promise<T>((resolve, reject) => {
    resolvePromise = resolve
    rejectPromise = reject
  })
  return { promise, resolve: resolvePromise, reject: rejectPromise }
}

function abortableResponse(init?: RequestInit): Promise<Response> {
  return new globalThis.Promise<Response>((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => {
      reject(new Error('aborted'))
    })
  })
}

describe('EasyFlagsClient performance', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn())
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('deduplicates concurrent evaluations of the same flag', async () => {
    const pending = deferred<Response>()
    vi.mocked(fetch).mockReturnValue(pending.promise)
    const client = new EasyFlagsClient(config)

    const first = client.evaluate('shared', { defaultValue: false })
    const second = client.evaluate('shared', { defaultValue: false })

    expect(fetch).toHaveBeenCalledTimes(1)
    pending.resolve(response(true))
    await expect(Promise.all([first, second])).resolves.toEqual([true, true])
  })

  it('serves stale values while refreshing them in the background', async () => {
    vi.useFakeTimers()
    const pending = deferred<Response>()
    vi.mocked(fetch).mockResolvedValueOnce(response('old')).mockReturnValueOnce(pending.promise)
    const client = new EasyFlagsClient({
      ...config,
      cache: { ttl: 1000, staleTtl: 5000 }
    })

    await expect(client.evaluate('swr', { defaultValue: 'default' })).resolves.toBe('old')
    await vi.advanceTimersByTimeAsync(1001)

    await expect(client.evaluate('swr', { defaultValue: 'default' })).resolves.toBe('old')
    expect(fetch).toHaveBeenCalledTimes(2)

    pending.resolve(response('new'))
    await vi.advanceTimersByTimeAsync(0)

    await expect(client.evaluate('swr', { defaultValue: 'default' })).resolves.toBe('new')
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('evicts the least recently used entry beyond maxCacheSize', async () => {
    vi.mocked(fetch).mockImplementation((input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      return Promise.resolve(response(url.includes('/a/') ? 'a' : url.includes('/b/') ? 'b' : 'c'))
    })
    const client = new EasyFlagsClient({ ...config, maxCacheSize: 2 })

    await client.evaluate('a', { defaultValue: '' })
    await client.evaluate('b', { defaultValue: '' })
    await client.evaluate('a', { defaultValue: '' })
    await client.evaluate('c', { defaultValue: '' })
    await client.evaluate('b', { defaultValue: '' })

    expect(fetch).toHaveBeenCalledTimes(4)
  })

  it('creates the same cache key regardless of context property order', () => {
    const first = buildCacheKey('user', { plan: 'pro', country: 'CO' }, 'flag')
    const second = buildCacheKey('user', { country: 'CO', plan: 'pro' }, 'flag')

    expect(first).toBe(second)
  })

  it('fails silently without caching when a circular context cannot be keyed', async () => {
    vi.mocked(fetch).mockResolvedValue(response(true))
    const client = new EasyFlagsClient(config)
    const context: Record<string, unknown> = {}
    context.self = context

    await expect(client.evaluate('circular', { defaultValue: false, context })).resolves.toBe(false)
  })

  it('aborts a request when timeoutMs elapses', async () => {
    vi.useFakeTimers()
    let requestSignal: AbortSignal | undefined
    const pending = deferred<Response>()
    vi.mocked(fetch).mockImplementation(async (_input, init) => {
      requestSignal = init?.signal ?? undefined
      return await pending.promise
    })
    const client = new EasyFlagsClient({ ...config, timeoutMs: 50 })

    const evaluation = client.evaluate('slow', { defaultValue: 'fallback' })
    const assertion = expect(evaluation).resolves.toBe('fallback')
    await vi.advanceTimersByTimeAsync(50)

    await assertion
    expect(requestSignal?.aborted).toBe(true)
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('cancels a request with the caller signal', async () => {
    vi.mocked(fetch).mockImplementation(async (_input, init) => await abortableResponse(init))
    const controller = new AbortController()
    const client = new EasyFlagsClient(config)

    const evaluation = client.evaluate('cancelled', {
      defaultValue: 'fallback',
      signal: controller.signal
    })
    controller.abort()

    await expect(evaluation).resolves.toBe('fallback')
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('retries a GET twice after retryable HTTP errors', async () => {
    vi.useFakeTimers()
    vi.spyOn(Math, 'random').mockReturnValue(0)
    vi.mocked(fetch)
      .mockResolvedValueOnce(response(null, { status: 500 }))
      .mockResolvedValueOnce(response(null, { status: 503 }))
      .mockResolvedValueOnce(response(true))
    const client = new EasyFlagsClient(config)

    const evaluation = client.evaluate('retry-get', { defaultValue: false })
    const assertion = expect(evaluation).resolves.toBe(true)
    await vi.advanceTimersByTimeAsync(1000)

    await assertion
    expect(fetch).toHaveBeenCalledTimes(3)
  })

  it('retries network failures for GET requests', async () => {
    vi.useFakeTimers()
    vi.spyOn(Math, 'random').mockReturnValue(0)
    vi.mocked(fetch)
      .mockRejectedValueOnce(new Error('network one'))
      .mockRejectedValueOnce(new Error('network two'))
      .mockResolvedValueOnce(response('online'))
    const client = new EasyFlagsClient(config)

    const evaluation = client.evaluate('retry-network', { defaultValue: 'offline' })
    const assertion = expect(evaluation).resolves.toBe('online')
    await vi.advanceTimersByTimeAsync(1000)

    await assertion
    expect(fetch).toHaveBeenCalledTimes(3)
  })

  it('does not retry POST requests after a 500 response', async () => {
    vi.mocked(fetch).mockResolvedValue(response(null, { status: 500 }))
    const client = new EasyFlagsClient(config)

    await expect(
      client.evaluate('post-no-retry', {
        defaultValue: 'fallback',
        context: { blob: 'x'.repeat(2000) }
      })
    ).resolves.toBe('fallback')
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('backs off repeated calls for two seconds after a network failure', async () => {
    vi.useFakeTimers()
    vi.spyOn(Math, 'random').mockReturnValue(0)
    vi.mocked(fetch).mockRejectedValue(new Error('worker down'))
    const client = new EasyFlagsClient(config)

    const first = client.evaluate('backoff', { defaultValue: 'fallback' })
    const firstAssertion = expect(first).resolves.toBe('fallback')
    await vi.advanceTimersByTimeAsync(1000)
    await firstAssertion
    expect(fetch).toHaveBeenCalledTimes(3)

    await expect(client.evaluate('backoff', { defaultValue: 'fallback' })).resolves.toBe('fallback')
    expect(fetch).toHaveBeenCalledTimes(3)
  })

  it('prefetches flags without waiting for the request to finish', async () => {
    const pending = deferred<Response>()
    vi.mocked(fetch).mockReturnValue(pending.promise)
    const client = new EasyFlagsClient(config)

    const prefetching = client.prefetch(['prefetched'])

    expect(fetch).toHaveBeenCalledTimes(1)
    pending.resolve(response(true))
    await prefetching
  })

  it('schedules constructor prewarm without blocking initialization', async () => {
    vi.useFakeTimers()
    vi.mocked(fetch).mockResolvedValue(response(true))

    const client = new EasyFlagsClient({ ...config, prewarm: ['warm-flag'] })
    expect(client).toBeDefined()
    expect(fetch).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(0)
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('reports network, cache and stale sources from evaluateDetailed', async () => {
    vi.useFakeTimers()
    vi.mocked(fetch)
      .mockResolvedValueOnce(response('network'))
      .mockResolvedValueOnce(response('refreshed'))
    const client = new EasyFlagsClient({ ...config, cache: { ttl: 1000 } })

    await expect(client.evaluateDetailed('detailed', { defaultValue: 'default' })).resolves.toEqual(
      { value: 'network', source: 'network' }
    )
    await expect(client.evaluateDetailed('detailed', { defaultValue: 'default' })).resolves.toEqual(
      { value: 'network', source: 'cache' }
    )

    await vi.advanceTimersByTimeAsync(1001)
    await expect(client.evaluateDetailed('detailed', { defaultValue: 'default' })).resolves.toEqual(
      { value: 'network', source: 'stale' }
    )
    await vi.advanceTimersByTimeAsync(0)
    await expect(client.evaluateDetailed('detailed', { defaultValue: 'default' })).resolves.toEqual(
      { value: 'refreshed', source: 'cache' }
    )
  })

  it('reports default and error sources without throwing', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(response(null, { error: 'missing' }))
      .mockRejectedValueOnce(new Error('offline'))
    const client = new EasyFlagsClient(config)

    await expect(client.evaluateDetailed('missing', { defaultValue: 'fallback' })).resolves.toEqual(
      { value: 'fallback', source: 'default' }
    )
    await expect(
      client.evaluateDetailed('offline', {
        defaultValue: 'fallback',
        context: { blob: 'x'.repeat(2000) }
      })
    ).resolves.toEqual({ value: 'fallback', source: 'error' })
  })

  it('emits evaluation, cache hit and refresh events', async () => {
    vi.useFakeTimers()
    vi.mocked(fetch).mockImplementation(() => Promise.resolve(response(true)))
    const client = new EasyFlagsClient({ ...config, cache: { ttl: 1000 } })
    const events: Array<{ type: string; featureKey: string; durationMs?: number }> = []
    client.onEvent((event) => {
      events.push(event)
    })

    await client.evaluateDetailed('events', { defaultValue: false })
    await client.evaluateDetailed('events', { defaultValue: false })
    await vi.advanceTimersByTimeAsync(1001)
    await client.evaluateDetailed('events', { defaultValue: false })
    await vi.advanceTimersByTimeAsync(0)

    expect(events.map((event) => event.type)).toEqual(
      expect.arrayContaining(['evaluate', 'cache_hit', 'refresh'])
    )
    expect(events.every((event) => event.featureKey === 'events')).toBe(true)
  })

  it('uses an injected logger for evaluation failures', async () => {
    const logger = { error: vi.fn(), debug: vi.fn() }
    vi.mocked(fetch).mockRejectedValue(new Error('offline'))
    const client = new EasyFlagsClient({ ...config, logger })

    await client.evaluate('logged-error', {
      defaultValue: 'fallback',
      context: { blob: 'x'.repeat(2000) }
    })

    expect(logger.error).toHaveBeenCalled()
  })

  it('keeps failures silent when an injected logger throws', async () => {
    const logger = {
      error: vi.fn(() => {
        throw new Error('logger failed')
      })
    }
    vi.mocked(fetch).mockRejectedValue(new Error('offline'))
    const client = new EasyFlagsClient({ ...config, logger })

    await expect(
      client.evaluate('silent-logger', {
        defaultValue: 'fallback',
        context: { blob: 'x'.repeat(2000) }
      })
    ).resolves.toBe('fallback')
  })
})
