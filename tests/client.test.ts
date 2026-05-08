import { describe, it, expect, vi, beforeEach } from 'vitest'
import { EasyFlagsClient } from '../src/client'

describe('EasyFlagsClient', () => {
  let client: EasyFlagsClient
  const config = {
    apiKey: 'test-key',
    spaceId: 1,
    environmentId: 1
  }

  beforeEach(() => {
    client = new EasyFlagsClient(config)
    vi.stubGlobal('fetch', vi.fn())
  })

  it('should initialize with provided config', () => {
    expect(client).toBeDefined()
  })

  it('should return value from API on success', async () => {
    const mockResponse = {
      feature_key: 'my-flag',
      value: true,
      matched: true
    }

    ;(global.fetch as any).mockResolvedValue({
      ok: true,
      json: async () => await Promise.resolve(mockResponse)
    })

    const result = await client.evaluate('my-flag', { defaultValue: false })
    expect(result).toBe(true)
    expect(global.fetch).toHaveBeenCalled()
  })

  it('should return defaultValue on API error (silent fail)', async () => {
    ;(global.fetch as any).mockResolvedValue({
      ok: false,
      status: 500
    })

    const result = await client.evaluate('my-flag', {
      defaultValue: 'fallback'
    })
    expect(result).toBe('fallback')
  })

  it('should return defaultValue on network failure', async () => {
    ;(global.fetch as any).mockRejectedValue(new Error('Network error'))

    const result = await client.evaluate('my-flag', {
      defaultValue: 'fallback'
    })
    expect(result).toBe('fallback')
  })

  it('should cache evaluation results', async () => {
    const mockResponse = {
      feature_key: 'cached-flag',
      value: true,
      matched: true
    }

    ;(global.fetch as any).mockResolvedValue({
      ok: true,
      json: async () => await Promise.resolve(mockResponse)
    })

    const result1 = await client.evaluate('cached-flag', { defaultValue: false })
    const result2 = await client.evaluate('cached-flag', { defaultValue: false })

    expect(result1).toBe(true)
    expect(result2).toBe(true)
    expect(global.fetch).toHaveBeenCalledTimes(1)
  })

  it('should clear cache', async () => {
    const mockResponse = {
      feature_key: 'test-flag',
      value: true,
      matched: true
    }

    ;(global.fetch as any).mockResolvedValue({
      ok: true,
      json: async () => await Promise.resolve(mockResponse)
    })

    await client.evaluate('test-flag', { defaultValue: false })
    client.clearCache()
    await client.evaluate('test-flag', { defaultValue: false })

    expect(global.fetch).toHaveBeenCalledTimes(2)
  })

  it('should disable cache when cache.enabled is false', async () => {
    const clientNoCache = new EasyFlagsClient({
      ...config,
      cache: { enabled: false }
    })

    const mockResponse = {
      feature_key: 'test-flag',
      value: true,
      matched: true
    }

    ;(global.fetch as any).mockResolvedValue({
      ok: true,
      json: async () => await Promise.resolve(mockResponse)
    })

    await clientNoCache.evaluate('test-flag', { defaultValue: false })
    await clientNoCache.evaluate('test-flag', { defaultValue: false })

    expect(global.fetch).toHaveBeenCalledTimes(2)
  })
})
