# AGENTS.md - Easy Flags SDK

## Dev Commands

```bash
npm run build     # Build with tsup (outputs to dist/)
npm run test     # Run vitest (node environment)
npm run lint    # ESLint
npm run check-types  # TypeScript type check
```

## Order

`lint -> check-types -> test` before committing.

## Architecture

- **Entry**: `src/index.ts` → exports from `client.ts` and `types.ts`
- **Client**: `EasyFlagsClient` class
- **Silent Fail**: Returns `defaultValue` on any error (network or API)

## Key Behavior

- Uses POST to `/api/features/{featureKey}/evaluate` with snake_case params
- Numeric `spaceId` and `environmentId` (previously strings)
- Default base URL: `https://easy-flags.orangeember.com/api`

## Features

- **Caching**: In-memory cache with configurable TTL (default 30s), disable via `cache: { enabled: false }`
- **Batch evaluation**: `evaluateAll(flags, { keys: [...] })` for parallel fetches
- **Typed evaluation**: Pass a `flags` map with typed keys for full type safety

### Usage Examples

```typescript
// Single evaluation with caching
const isEnabled = await client.evaluate('new-ui-v2', { defaultValue: false })

// Batch evaluation with typed keys
const flags = {
  showBanner: 'banner-feature',
  newCheckout: 'checkout-v2',
} as const
const results = await client.evaluateAll(flags, {
  keys: ['showBanner', 'newCheckout'],
  defaultValue: false,
})
// results.showBanner is typed as boolean | undefined

// Disable caching
const clientNoCache = new EasyFlagsClient({
  apiKey, spaceId: 1, environmentId: 1,
  cache: { enabled: false }
})
```

## Build Output

- `dist/index.js` (CommonJS)
- `dist/index.mjs` (ESM)
- `dist/index.d.ts` (Types)

## Release Commands

```bash
npm run release:patch  # Bump patch version (1.0.0 -> 1.0.1)
npm run release:minor  # Bump minor version (1.0.0 -> 1.1.0)
npm run release:major  # Bump major version (1.0.0 -> 2.0.0)
```

Uses release-it with conventional-changelog. Commits are auto-grouped.