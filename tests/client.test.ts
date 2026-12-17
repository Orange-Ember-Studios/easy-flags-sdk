import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  EasyFlagsClient,
  resolveBaseUrl,
  buildEvaluateUrl,
  shouldUseGet,
  SMART_CONTEXT_GET_LIMIT_BYTES
} from '../src/client'

describe('EasyFlagsClient', () => {
  let client: EasyFlagsClient
  const config = {
    apiKey: 'test-key',
    spaceId: 1,
    environmentId: 1
  }

  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn())
    client = new EasyFlagsClient(config)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  function mockOk(value: unknown): void {
    ;(globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValue({
      ok: true,
      status: 200,
      statusText: 'OK',
      json: async () =>
        await Promise.resolve({
          feature_key: 'my-flag',
          value,
          evaluation_time_ms: 1,
          environment: 1,
          tracked: true
        })
    })
  }

  function lastFetchCall(): [string, RequestInit | undefined] {
    const calls = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls as Array<
      [string, RequestInit | undefined]
    >
    const last = calls.at(-1)
    if (last === undefined) {
      throw new Error('Expected at least one fetch call')
    }
    return last
  }

  it('should initialize with provided config', () => {
    expect(client).toBeDefined()
  })

  it('should return value from API on success', async () => {
    mockOk(true)
    const result = await client.evaluate('my-flag', { defaultValue: false })
    expect(result).toBe(true)
    expect(globalThis.fetch).toHaveBeenCalledTimes(1)
  })

  it('should return defaultValue on HTTP 500 (silent fail)', async () => {
    ;(globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValue({
      ok: false,
      status: 500,
      statusText: 'Internal Server Error'
    })
    const result = await client.evaluate('my-flag', { defaultValue: 'fallback' })
    expect(result).toBe('fallback')
  })

  it('should return defaultValue on network failure (silent fail)', async () => {
    ;(globalThis.fetch as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('Network error'))
    const result = await client.evaluate('my-flag', { defaultValue: 'fallback' })
    expect(result).toBe('fallback')
  })

  it('should return defaultValue when the response body carries an error', async () => {
    ;(globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValue({
      ok: true,
      status: 200,
      statusText: 'OK',
      json: async () =>
        await Promise.resolve({
          feature_key: 'my-flag',
          value: null,
          evaluation_time_ms: 1,
          environment: 1,
          tracked: false,
          error: 'flag not found'
        })
    })
    const result = await client.evaluate('my-flag', { defaultValue: 'fallback' })
    expect(result).toBe('fallback')
  })

  it('should not cache responses that carry an error', async () => {
    ;(globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValue({
      ok: true,
      status: 200,
      statusText: 'OK',
      json: async () =>
        await Promise.resolve({
          feature_key: 'my-flag',
          value: 'should-not-be-cached',
          evaluation_time_ms: 1,
          environment: 1,
          tracked: false,
          error: 'partial evaluation error'
        })
    })
    const first = await client.evaluate('my-flag', { defaultValue: 'fallback' })
    const second = await client.evaluate('my-flag', { defaultValue: 'fallback' })
    expect(first).toBe('fallback')
    expect(second).toBe('fallback')
    expect(globalThis.fetch).toHaveBeenCalledTimes(2)
  })

  it('should cache successful evaluations', async () => {
    mockOk(true)
    const result1 = await client.evaluate('cached-flag', { defaultValue: false })
    const result2 = await client.evaluate('cached-flag', { defaultValue: false })
    expect(result1).toBe(true)
    expect(result2).toBe(true)
    expect(globalThis.fetch).toHaveBeenCalledTimes(1)
  })

  it('should expire cached evaluations after the configured TTL', async () => {
    vi.useFakeTimers()
    try {
      const ttlClient = new EasyFlagsClient({ ...config, cache: { ttl: 1000 } })
      mockOk('v1')
      const first = await ttlClient.evaluate('ttl-flag', { defaultValue: 'fallback' })
      expect(first).toBe('v1')
      vi.advanceTimersByTime(500)
      const cached = await ttlClient.evaluate('ttl-flag', { defaultValue: 'fallback' })
      expect(cached).toBe('v1')
      expect(globalThis.fetch).toHaveBeenCalledTimes(1)
      vi.advanceTimersByTime(1500)
      const refreshed = await ttlClient.evaluate('ttl-flag', { defaultValue: 'fallback' })
      expect(refreshed).toBe('v1')
      expect(globalThis.fetch).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('should clear cache', async () => {
    mockOk(true)
    await client.evaluate('test-flag', { defaultValue: false })
    client.clearCache()
    await client.evaluate('test-flag', { defaultValue: false })
    expect(globalThis.fetch).toHaveBeenCalledTimes(2)
  })

  it('should disable cache when cache.enabled is false', async () => {
    const clientNoCache = new EasyFlagsClient({ ...config, cache: { enabled: false } })
    mockOk(true)
    await clientNoCache.evaluate('test-flag', { defaultValue: false })
    await clientNoCache.evaluate('test-flag', { defaultValue: false })
    expect(globalThis.fetch).toHaveBeenCalledTimes(2)
  })

  it('should build the evaluate URL without duplicating /api when baseUrl includes it', async () => {
    const apiClient = new EasyFlagsClient({
      ...config,
      baseUrl: 'https://easy-flags.orangeember.com/api'
    })
    mockOk(true)
    await apiClient.evaluate('my-flag', { defaultValue: false })
    const [url] = lastFetchCall()
    expect(
      url.startsWith('https://easy-flags.orangeember.com/api/features/my-flag/evaluate?')
    ).toBe(true)
    expect(url).not.toContain('/api/api/')
  })

  it('should build the evaluate URL when baseUrl does not include /api', async () => {
    const bareClient = new EasyFlagsClient({
      ...config,
      baseUrl: 'https://easy-flags.orangeember.com'
    })
    mockOk(true)
    await bareClient.evaluate('my-flag', { defaultValue: false })
    const [url] = lastFetchCall()
    expect(
      url.startsWith('https://easy-flags.orangeember.com/api/features/my-flag/evaluate?')
    ).toBe(true)
    expect(url).not.toContain('/api/api/')
  })

  it('should use the default baseUrl without duplicating /api', async () => {
    mockOk(true)
    await client.evaluate('my-flag', { defaultValue: false })
    const [url] = lastFetchCall()
    expect(
      url.startsWith('https://easy-flags.orangeember.com/api/features/my-flag/evaluate?')
    ).toBe(true)
    expect(url).not.toContain('/api/api/')
  })

  it('should normalize baseUrl variants', () => {
    expect(resolveBaseUrl(undefined)).toBe('https://easy-flags.orangeember.com')
    expect(resolveBaseUrl('https://easy-flags.orangeember.com/')).toBe(
      'https://easy-flags.orangeember.com'
    )
    expect(resolveBaseUrl('https://easy-flags.orangeember.com/api')).toBe(
      'https://easy-flags.orangeember.com'
    )
    expect(resolveBaseUrl('https://easy-flags.orangeember.com/api/')).toBe(
      'https://easy-flags.orangeember.com'
    )
    expect(resolveBaseUrl('http://localhost:4321')).toBe('http://localhost:4321')
    expect(resolveBaseUrl('http://localhost:4321/api')).toBe('http://localhost:4321')
    expect(buildEvaluateUrl('https://example.com', 'my-flag')).toBe(
      'https://example.com/api/features/my-flag/evaluate'
    )
  })

  it('should use GET with query params for a small context', async () => {
    mockOk('blue')
    const result = await client.evaluate<string>('signup-btn-color', {
      defaultValue: '#000000',
      userId: 'user_123',
      context: { plan: 'premium', country: 'US' }
    })
    expect(result).toBe('blue')
    const [url, init] = lastFetchCall()
    expect(init?.method).toBe('GET')
    expect(init?.body).toBeUndefined()
    const parsed = new URL(url)
    expect(parsed.pathname).toBe('/api/features/signup-btn-color/evaluate')
    expect(parsed.searchParams.get('space_id')).toBe('1')
    expect(parsed.searchParams.get('environment_id')).toBe('1')
    expect(parsed.searchParams.get('api_key')).toBe('test-key')
    expect(parsed.searchParams.get('user_id')).toBe('user_123')
    expect(JSON.parse(parsed.searchParams.get('context') ?? '{}')).toEqual({
      plan: 'premium',
      country: 'US'
    })
  })

  it('should use GET when no context is provided', async () => {
    mockOk(true)
    await client.evaluate('my-flag', { defaultValue: false })
    const [url, init] = lastFetchCall()
    expect(init?.method).toBe('GET')
    const parsed = new URL(url)
    expect(parsed.searchParams.get('user_id')).toBeNull()
    expect(parsed.searchParams.get('context')).toBeNull()
  })

  it('should use POST with a JSON body for a large context', async () => {
    mockOk(true)
    const largeContext: Record<string, unknown> = {
      blob: 'x'.repeat(SMART_CONTEXT_GET_LIMIT_BYTES + 500)
    }
    await client.evaluate('my-flag', {
      defaultValue: false,
      userId: 'user_123',
      context: largeContext
    })
    const [url, init] = lastFetchCall()
    expect(init?.method).toBe('POST')
    expect(new URL(url).search).toBe('')
    const rawBody = init?.body
    const bodyText = typeof rawBody === 'string' ? rawBody : '{}'
    const body = JSON.parse(bodyText) as Record<string, unknown>
    expect(body.space_id).toBe(1)
    expect(body.environment_id).toBe(1)
    expect(body.api_key).toBe('test-key')
    expect(body.user_id).toBe('user_123')
    expect(body.context).toEqual(largeContext)
  })

  it('should switch between GET and POST at the Smart Context threshold', () => {
    expect(shouldUseGet(undefined, undefined)).toBe(true)
    expect(shouldUseGet('user_1', { plan: 'premium' })).toBe(true)
    expect(shouldUseGet('user_1', { blob: 'x'.repeat(SMART_CONTEXT_GET_LIMIT_BYTES + 500) })).toBe(
      false
    )
  })

  it('should return cached falsy values such as false and 0', async () => {
    mockOk(false)
    const first = await client.evaluate('bool-flag', { defaultValue: true })
    const second = await client.evaluate('bool-flag', { defaultValue: true })
    expect(first).toBe(false)
    expect(second).toBe(false)
    expect(globalThis.fetch).toHaveBeenCalledTimes(1)

    const zeroClient = new EasyFlagsClient(config)
    mockOk(0)
    const zeroFirst = await zeroClient.evaluate('zero-flag', { defaultValue: 99 })
    const zeroSecond = await zeroClient.evaluate('zero-flag', { defaultValue: 99 })
    expect(zeroFirst).toBe(0)
    expect(zeroSecond).toBe(0)
    expect(globalThis.fetch).toHaveBeenCalledTimes(2)
  })

  it('should evaluateAll with one request per flag', async () => {
    mockOk(true)
    const flags = { showBanner: 'banner-feature', newCheckout: 'checkout-v2' } as const
    const results = await client.evaluateAll(flags, {
      keys: ['showBanner', 'newCheckout'],
      defaultValue: false
    })
    expect(results.showBanner).toBe(true)
    expect(results.newCheckout).toBe(true)
    expect(globalThis.fetch).toHaveBeenCalledTimes(2)
  })
})
