import { describe, it, expect, vi, beforeEach } from 'vitest'
import { EasyFlagsClient } from '../src/client'

describe('EasyFlagsClient', () => {
  let client: EasyFlagsClient
  const config = {
    apiKey: 'test-key',
    spaceId: 'test-space',
    environmentId: 'test-env'
  }

  beforeEach(() => {
    client = new EasyFlagsClient(config)
    vi.stubGlobal('fetch', vi.fn())
  })

  it('should initialize with provided config', () => {
    // @ts-ignore
    expect(client.config).toEqual({
      ...config,
      baseUrl: 'https://easy-flags.orangeember.com/api',
      debug: false
    })
  })

  it('should return value from API on success', async () => {
    const mockResponse = {
      value: true,
      matched: true
    }

    ;(global.fetch as any).mockResolvedValue({
      ok: true,
      json: async () => await Promise.resolve(mockResponse)
    })

    const result = await client.evaluate('my-flag', { defaultValue: false })
    expect(result).toBe(true)
    expect(global.fetch).toHaveBeenCalledWith(
      expect.stringContaining('/api/features/my-flag/evaluate'),
      expect.any(Object)
    )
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

  it('should use GET for small context', async () => {
    ;(global.fetch as any).mockResolvedValue({
      ok: true,
      json: async () => await Promise.resolve({ value: true })
    })

    await client.evaluate('my-flag', {
      defaultValue: false,
      userId: 'user-1',
      context: { role: 'admin' }
    })

    const [url, options]: [string, any] = (global.fetch as any).mock.calls[0]
    expect(options.method).toBe('GET')
    expect(url).toContain('userId=user-1')
    expect(url).toContain('context=')
  })

  it('should use POST for large context', async () => {
    ;(global.fetch as any).mockResolvedValue({
      ok: true,
      json: async () => await Promise.resolve({ value: true })
    })

    const largeContext = { data: 'a'.repeat(3000) }
    await client.evaluate('my-flag', {
      defaultValue: false,
      context: largeContext
    })

    const [, options]: [string, any] = (global.fetch as any).mock.calls[0]
    expect(options.method).toBe('POST')
    expect(JSON.parse(options.body)).toEqual({
      context: largeContext
    })
  })
})
