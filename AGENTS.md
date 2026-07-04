## Dependency Management & Imports

- External libraries in JavaScript files must be imported via full browser-compatible HTTPS CDN URLs (e.g., `https://cdn.jsdelivr.net/...`). Do not use bare npm specifiers.
- Add external dependencies to `index.html` via CDN `<script>` tags, never via local npm bundling.

## State & DOM Management

- Always mutate `State.wildcards` directly to update data; do not perform direct DOM manipulations for data state updates.

## YAML Parsing

- Use `YAML.parseDocument()` and `State.processYamlNode()` to parse YAML files with comment/instruction preservation. Do not use standard `YAML.parse()`.

## Testing

- `npm test`
- Always import the custom test fixture from `tests/fixtures.js` (e.g., `const { test } = require('./fixtures')`) instead of the base `@playwright/test` for E2E tests.
