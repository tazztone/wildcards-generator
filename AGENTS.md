## Build, TypeScript & Dependency Management

- Bundled with **Vite** (`vite.config.mts`) and incremental strict **TypeScript** (`tsconfig.json`: `strict: true`, `allowJs: true`).
- Install runtime dependencies via `npm` and import them as ES modules (`yaml`, `dompurify`, `jszip`); do **not** add runtime `<script>` tags to `index.html` (production CSP enforces `script-src 'self'`).
- Keep Tailwind CSS compiled via `@tailwindcss/vite` (`@import "tailwindcss";` in `css/wildcards.css`).

## State & DOM Management

- Always mutate `State.wildcards` directly to update data; do not perform direct DOM manipulations for data state updates.
- Category `<details>` bodies are lazily hydrated on first expansion (`UI.hydrateCategory` / `UI.hydratePathAncestors`); call those helpers before querying collapsed descendants.

## YAML Parsing

- Use `YAML.parseDocument()` and `State.processYamlNode()` to parse YAML files with comment/instruction preservation. Do not use standard `YAML.parse()`.

## Verification & Testing

- `npm run typecheck` (`tsc --noEmit`)
- `npm run lint` (`eslint js`)
- `npm run test:unit` (Vitest unit tests in `tests/unit/`)
- `npm run build` (Vite production build + CSP injection + static asset copy)
- `npm test` (Playwright E2E tests in `tests/*.spec.js`)
- Always import the custom test fixture from `tests/fixtures.js` (e.g., `const { test } = require('./fixtures')`) instead of the base `@playwright/test` for E2E tests.
