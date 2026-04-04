---
name: TDD (Red-Green-Refactor)
description: A strict Test-Driven Development workflow for building reliable software through red-green cycles.
---

# TDD (Red-Green-Refactor) Workflow

Follow these steps for every new feature or bug fix:

## Phase 1: Red (Define Expectations)
1.  **Write a test**: Create a new test case that defines the desired behavior.
2.  **Run tests**: Confirm that the test fails (Red). Ensure it fails for the right reason (e.g., "function is not defined" or "assertion failed").
3.  **No production code**: Do NOT write any production code in this phase.

## Phase 2: Green (Make it Pass)
1.  **Write minimal code**: Implement the bare minimum logic required to pass the failing test.
2.  **Run tests**: Confirm that the test passes (Green).
3.  **Stop**: Once the test passes, do not add any additional functionality or complexity.

## Phase 3: Refactor (Clean Up)
1.  **Review code**: Look for duplication, bad naming, or potential optimizations.
2.  **Improve code**: Refactor the implementation without changing external behavior.
3.  **Run tests**: Ensure the test suite remains Green after every refactoring step.

## Rules
- **One test at a time**: Focus on a single failing test before moving to the next.
- **Continuous verification**: Run the test runner (e.g., `npm test`, `vitest`) frequently.
- **No skipping phases**: Never write production code without a failing test, and never leave a mess after passing a test.

---

### Command Reference (Vitest)
```bash
# Run all tests
npm test

# Run specific test file
npx vitest src/__tests__/my-test.ts

# Watch mode
npx vitest
```
