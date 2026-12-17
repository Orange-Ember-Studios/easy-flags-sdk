# Easy Flags SDK

Official TypeScript SDK for the **Easy Flags** feature flag management platform. Manage features toggles, rollouts, and targeting rules with ease in your Node.js or Browser applications.

## Key Features

- 🚀 **Universal Support**: Works seamlessly in Node.js, Browsers, and Edge environments.
- 🛡️ **Strongly Typed**: Full TypeScript support with generics for flag values.
- 📉 **Smart Context**: Automatically optimizes requests (GET with query params for small contexts, POST with a JSON body for larger ones, threshold 1 KB of payload).
- 🔇 **Silent Fail**: Never breaks your app – returns user-defined defaults if the service is unavailable.
- ⚡ **Fast by Default**: Stale-while-revalidate cache, in-flight dedupe and an LRU bound keep repeated evaluations off the network.
- ⏱️ **Bounded Requests**: Per-request timeout with `AbortController` and GET-only retries with backoff.
- 📦 **Modern Bundle**: Shipped in ESM and CommonJS formats.

## Installation

```bash
npm install @orange-ember/easy-flags-sdk
# or
yarn add @orange-ember/easy-flags-sdk
# pnpm
pnpm add @orange-ember/easy-flags-sdk
```

## Quick Start

### 1. Initialize the Client

```typescript
import { EasyFlagsClient } from "@orange-ember/easy-flags-sdk";

const client = new EasyFlagsClient({
  apiKey: "your-api-key",
  spaceId: 1,
  environmentId: 1,
});
```

### 2. Evaluate a Flag

```typescript
// Basic boolean toggle
const isFeatureEnabled = await client.evaluate("new-ui-v2", {
  defaultValue: false,
});

if (isFeatureEnabled) {
  renderNewUI();
}
```

### 3. Using Smart Context & Generics

Pass a `userId` and a custom `context` for advanced targeting and deterministic rollouts.

```typescript
const buttonColor = await client.evaluate<string>("signup-btn-color", {
  defaultValue: "#000000",
  userId: "user_123",
  context: {
    plan: "premium",
    country: "US",
  },
});
```

## Advanced Configuration

| Option          | Type      | Default                                    | Description                                      |
| --------------- | --------- | ------------------------------------------ | ------------------------------------------------ |
| `apiKey`        | `string`  | **Required**                               | Your Easy Flags API Key.                         |
| `spaceId`       | `number`  | **Required**                               | The ID of your Space.                            |
| `environmentId` | `number`  | **Required**                               | The ID of the environment (e.g. prod, staging). |
| `baseUrl`       | `string`  | `https://easy-flags.orangeember.com`       | Custom API base URL (with or without `/api`).    |
| `debug`         | `boolean` | `false`                                    | Enable console logging for debugging.            |
| `cache`         | `object`  | `{ enabled: true, ttl: 30000 }`            | In-memory cache TTL in ms; disable with `enabled: false`. Also accepts `staleTtl` and `maxCacheSize`. |
| `staleTtl`      | `number \| Record<string, number>` | `60000` (capped by `maxStale`) | How long an expired entry stays usable while it refreshes in the background, globally or per flag. |
| `maxStale`      | `number`  | `60000`                                    | Upper bound applied to `staleTtl`.               |
| `maxCacheSize`  | `number`  | `200`                                      | Maximum entries kept in the LRU cache.            |
| `timeoutMs`     | `number`  | `3000`                                     | Timeout per request in ms.                       |
| `prewarm`       | `string[]`| `[]`                                       | Flag keys fetched in the background after construction. |
| `logger`        | `object \| function` | silent                            | Injectable logger (`debug`, `info`, `warn`, `error`) or a plain function. |

## Caching

The client keeps an in-memory cache with stale-while-revalidate semantics:

- **Fresh hit** – the entry is returned immediately (`source: "cache"`).
- **Stale hit** – an expired entry is still returned immediately (`source: "stale"`) and refreshed in the background.
- **Dedupe** – concurrent evaluations of the same flag, user and context share a single in-flight request.
- **LRU** – once `maxCacheSize` is reached, the least recently used entry is evicted.
- **Stable key** – the cache key is built canonically from flag key, `userId` and `context`, so key order does not matter and circular contexts never throw.

```typescript
const client = new EasyFlagsClient({
  apiKey: "your-api-key",
  spaceId: 1,
  environmentId: 1,
  cache: { enabled: true, ttl: 30_000, staleTtl: { "checkout-v2": 120_000 } },
  maxStale: 60_000,
  maxCacheSize: 500,
});
```

`staleTtl` can also be overridden per call, and `clearCache()` empties the cache and the failure backoff map.

```typescript
const checkout = await client.evaluate("checkout-v2", {
  defaultValue: false,
  staleTtl: 10_000,
});

client.clearCache();
```

## Timeouts & Retries

Every request is bounded by `timeoutMs` (default `3000`) through an `AbortController`. A per-call `timeoutMs` or `signal` overrides it.

```typescript
const controller = new AbortController();

const flag = await client.evaluate("new-ui-v2", {
  defaultValue: false,
  timeoutMs: 1_500,
  signal: controller.signal,
});
```

Retries apply **only** to GET requests that fail with a network error or a 5xx response, with exponential backoff and jitter, up to 2 retries. After a failure the client backs off for ~2s before hitting the network again for the same flag and context.

## Prewarming

`prewarm` fetches flags in the background right after construction, scheduled with `requestIdleCallback` (or `setTimeout(0)` where unavailable) so it never blocks. `prefetch()` does the same on demand.

```typescript
const client = new EasyFlagsClient({
  apiKey: "your-api-key",
  spaceId: 1,
  environmentId: 1,
  prewarm: ["new-ui-v2", "checkout-v2"],
});

await client.prefetch(["signup-btn-color"]);
```

## Events

`onEvent()` subscribes to evaluation telemetry and returns an unsubscribe function. Events are `evaluate`, `cache_hit`, `error` and `refresh`, each with `featureKey` and an optional `durationMs`.

```typescript
const unsubscribe = client.onEvent((event) => {
  metrics.track(event.type, { featureKey: event.featureKey, durationMs: event.durationMs });
});

unsubscribe();
```

Handler errors never break evaluations. Pass `logger` to route SDK logs to your own sink instead of the console.

```typescript
const client = new EasyFlagsClient({
  apiKey: "your-api-key",
  spaceId: 1,
  environmentId: 1,
  logger: { error: (message) => errorReporter.capture(message) },
});
```

## Detailed Evaluation

`evaluateDetailed()` returns the value together with where it came from: `network`, `cache`, `stale`, `default` or `error`.

```typescript
const { value, source } = await client.evaluateDetailed<boolean>("new-ui-v2", {
  defaultValue: false,
});

if (source === "stale") recordServedStale("new-ui-v2");
```

`evaluate()` is the shorthand that returns only `value`.

## Error Handling

The SDK implements a "Silent Fail" strategy. If a network request fails or the service returns an error, the `evaluate` method catch the error and return the `defaultValue` provided in the options.

```typescript
const flag = await client.evaluate("my-flag", {
  defaultValue: "safe-value",
});
// result is always 'safe-value' if something goes wrong
```

## Batch Evaluation

`evaluateAll()` evaluates several flags in parallel, one request per flag. The server has no batch endpoint, so this is an N-request fan-out rather than a single call — prefer it only when you need multiple flags at once and can afford the extra round-trips.

```typescript
const flags = { showBanner: "banner-feature", newCheckout: "checkout-v2" } as const;
const results = await client.evaluateAll(flags, {
  keys: ["showBanner", "newCheckout"],
  defaultValue: false,
});
```

## License

Apache-2.0 © Orange Ember Studios
