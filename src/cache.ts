import type { CacheEntry } from './types'

type CacheValue = unknown

export interface CacheStore {
  get: (key: string) => CacheValue
  getEntry: (key: string) => CacheEntry<CacheValue> | undefined
  set: (key: string, value: CacheValue, ttl: number, staleTtl?: number) => void
  delete: (key: string) => void
  clear: () => void
  cleanup: () => void
  size: () => number
}

export const DEFAULT_CACHE_TTL_MS = 30000
export const DEFAULT_MAX_STALE_MS = 60000
export const DEFAULT_MAX_CACHE_SIZE = 200
const CACHE_CLEANUP_INTERVAL_MS = 1000

function canonicalPrimitive(value: unknown): { handled: boolean; serialized?: string } {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') {
    return { handled: true, serialized: JSON.stringify(value) }
  }
  if (typeof value === 'number') {
    return { handled: true, serialized: Number.isFinite(value) ? JSON.stringify(value) : 'null' }
  }
  if (typeof value === 'bigint') {
    throw new TypeError('BigInt values cannot be cache keys')
  }
  if (typeof value !== 'object') {
    return { handled: true }
  }
  return { handled: false }
}

function canonicalObject(value: object, seen: WeakSet<object>): string {
  const objectValue = value as Record<string, unknown>
  if (typeof objectValue.toJSON === 'function') {
    return canonicalStringify(objectValue.toJSON(), seen) ?? ''
  }
  if (seen.has(objectValue)) {
    throw new TypeError('Circular contexts cannot be cache keys')
  }
  seen.add(objectValue)
  try {
    if (Array.isArray(value)) {
      return `[${value.map((item) => canonicalStringify(item, seen) ?? 'null').join(',')}]`
    }
    const entries = Object.keys(objectValue)
      .sort()
      .flatMap((key) => {
        const serialized = canonicalStringify(objectValue[key], seen)
        return serialized === undefined ? [] : [`${JSON.stringify(key)}:${serialized}`]
      })
    return `{${entries.join(',')}}`
  } finally {
    seen.delete(objectValue)
  }
}

function canonicalStringify(value: unknown, seen = new WeakSet<object>()): string | undefined {
  const primitive = canonicalPrimitive(value)
  return primitive.handled ? primitive.serialized : canonicalObject(value as object, seen)
}

function hashCacheKey(value: string): string {
  let hash = 2166136261
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index)
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0).toString(36)
}

export function buildCacheKey(
  userId: string | undefined,
  context: Record<string, unknown> | undefined,
  featureKey: string
): string {
  const canonical = canonicalStringify({ featureKey, userId, context })
  return `${featureKey}:${hashCacheKey(canonical ?? '')}`
}

export function createCacheStore(maxCacheSize = DEFAULT_MAX_CACHE_SIZE): CacheStore {
  const store = new Map<string, CacheEntry<CacheValue>>()
  const cleanup = () => {
    const now = Date.now()
    for (const [key, entry] of store) {
      if ((entry.staleExpiresAt ?? entry.expiresAt) <= now) store.delete(key)
    }
  }
  const getEntry = (key: string): CacheEntry<CacheValue> | undefined => {
    const entry = store.get(key)
    if (entry === undefined) return undefined
    if ((entry.staleExpiresAt ?? entry.expiresAt) <= Date.now()) {
      store.delete(key)
      return undefined
    }
    store.delete(key)
    store.set(key, entry)
    return entry
  }
  const timer = setInterval(cleanup, CACHE_CLEANUP_INTERVAL_MS)
  const { unref } = timer as unknown as { unref?: () => void }
  if (typeof unref === 'function') unref.call(timer)

  const set = (key: string, value: CacheValue, ttl: number, staleTtl = 0) => {
    cleanup()
    if (maxCacheSize <= 0) return
    store.delete(key)
    const expiresAt = Date.now() + ttl
    store.set(key, { value, expiresAt, staleExpiresAt: expiresAt + staleTtl })
    while (store.size > maxCacheSize) {
      const { value: oldest } = store.keys().next()
      if (oldest === undefined) break
      store.delete(oldest)
    }
  }

  return {
    get(key) {
      const entry = getEntry(key)
      return entry !== undefined && entry.expiresAt > Date.now() ? entry.value : undefined
    },
    getEntry,
    set,
    delete(key) {
      store.delete(key)
    },
    clear() {
      store.clear()
    },
    cleanup,
    size() {
      cleanup()
      return store.size
    }
  }
}

export function createDisabledCache(): CacheStore {
  const noop = () => undefined
  return {
    get: noop,
    getEntry: noop,
    set: noop,
    delete: noop,
    clear: noop,
    cleanup: noop,
    size: () => 0
  }
}
