# Instructions for AI Agents

This file contains context and rules for AI agents working on this repository.

## 📌 Project Overview
**Wildcards Generator** is a client-side SPA for managing and generating dynamic prompt lists ("wildcards") for AI image generation. It features a hierarchical list view, a mindmap visualization, and LLM-powered generation.

The application is a client-side SPA bundled with **Vite** and written in vanilla **TypeScript + ES Modules** (zero UI framework). Production builds compile Tailwind CSS v4, bundle all runtime dependencies (`yaml`, `dompurify`, `jszip`), and enforce a strict `script-src 'self'` CSP.

## 🛠️ Technology Stack
*   **Core**: Vanilla TypeScript (`strict: true`, `allowJs: true`) & ES Modules, HTML5, CSS3.
*   **Build Tool**: Vite (`vite.config.mts`) — fast HMR-free dev server on port 3000 and static `dist/` production bundle.
*   **Styling**:
    *   Compiled Tailwind CSS v4 (`@tailwindcss/vite`, `@import "tailwindcss";` in `css/wildcards.css`).
    *   `css/wildcards.css` for custom glassmorphism component styles and dark/light theme (`@custom-variant dark`).
    *   **Prompt Caching**: Enabled for OpenRouter (via `js/api/providers.ts` multipart messages).
*   **Bundled Libraries**:
    *   `vendor/mind-elixir` (Mindmap visualization)
    *   `yaml` (Data parsing/stringifying with comment preservation)
    *   `jszip` (Exporting ZIP archives)
    *   `dompurify` (HTML sanitization)
*   **Quality & Testing**: TypeScript (`npm run typecheck`), ESLint (`npm run lint`), Vitest (`npm run test:unit`), Playwright (`npm test`).

## 📝 Development Standards

### Code Style
- **TypeScript**: Prefer strict `.ts` for new/refactored modules under `js/`. Keep concerns modular (`js/api/`, `js/ui/`, `js/modules/`).
- **CSS**: Use compiled Tailwind CSS utility classes where possible. Use `css/wildcards.css` for custom components.
- **HTML**: Keep structure semantic; never add runtime CDN `<script>` tags to `index.html`.

### Contribution Workflow
1.  **Checks**: Ensure `npm run typecheck`, `npm run lint`, `npm run test:unit`, `npm run build`, and `npm test` pass before finishing.
2.  **Repo Structure**: Keep all application source inside `js/` and CSS inside `css/`.

## ⚡ Core Directives

1.  **Bundled Dependencies Only**: Install runtime libraries via npm and import them as ES modules — no CDN `<script>` tags or external ESM URLs in app source.
2.  **Type Safety**: Configured in `tsconfig.json` (`strict: true`, `allowJs: true`). Fix all `tsc --noEmit` errors.
3.  **Event Delegation**:
    *   `app.js` is the controller handling event delegation on the main container.
    *   Avoid `event.stopPropagation()` unless absolutely necessary.
4.  **Lazy Category Hydration**: Collapsed `<details>` categories are marked `data-lazy="true"` and hydrated on first expansion (`UI.hydrateCategory` / `UI.hydratePathAncestors`).
5.  **Verification Commands**:
    *   `npm run dev` (Starts Vite server on port 3000)
    *   `npm run typecheck` / `npm run lint` / `npm run test:unit` / `npm run build`
    *   `npm test` (Runs Playwright E2E suite)

## 📂 Project Structure

```text
├── index.html           # Entry point (loads /js/main.ts)
├── vite.config.mts      # Vite + Tailwind v4 + static assets + CSP plugin
├── css/wildcards.css    # Tailwind entry & custom component styling
├── js/                  # TypeScript & ES Modules
│   ├── main.ts          # Bootstrap & localhost test exports
│   ├── app.js           # Main controller
│   ├── state.ts         # Reactive deep-proxy state & debounced persistence
│   ├── ui.js            # DOM rendering facade (lazy hydration)
│   ├── ui/              # Decomposed UI modules (dialogs, logs, search)
│   ├── api.ts           # API queue, cache & orchestration facade
│   ├── api/             # Decomposed API modules (providers, response-parser, benchmarks)
│   ├── logger.ts        # IndexedDB Logging Wrapper
│   ├── config.ts        # Configuration & encrypted API keys
│   ├── crypto.ts        # WebCrypto AES-GCM key management
│   ├── schema-validator.ts # Runtime JSON schema validator
│   ├── template-engine.ts  # Hybrid prompt template engine
│   ├── utils.ts         # Sanitization, debounce, helpers
│   └── modules/         # Feature modules (mindmap, drag-drop, import-export, pwa, settings)
├── data/                # Initial wildcard data (YAML)
├── tests/
│   ├── unit/            # Vitest unit tests (*.test.ts)
│   └── *.spec.js        # Playwright E2E specs
└── docs/                # Architecture, guides, & API docs
```

### Core Module Responsibilities

| Module | File | Responsibilities |
|--------|------|------------------|
| **Entry** | `js/main.ts` | Initializes the app, binds bundled fallbacks, and conditionally exposes modules on localhost for tests. |
| **Logic** | `js/app.js` | Controller handling initialization, event delegation, and coordination between State, UI, and API. |
| **State** | `js/state.ts` | Reactive Deep Proxy state with debounced `localStorage` persistence, history snapshots, and `deepDiff`. |
| **UI** | `js/ui.js` + `js/ui/*.ts` | DOM rendering facade with lazy `<details>` hydration, plus typed submodules for dialogs, logs, and search/focus. |
| **API** | `js/api.ts` + `js/api/*.ts` | Queue/cache orchestration plus typed submodules for provider requests, response parsing, and benchmarks. |
| **Config** | `js/config.ts` | Manages configuration defaults, user overrides, and encrypted API key persistence. |
| **Utils** | `js/utils.ts` | Sanitization (`dompurify`), debouncing with `.flush()`/`.cancel()`, cloning, escaping. |

### Feature Modules (`js/modules/`)

| Module | File | Responsibilities |
|--------|------|------------------|
| **Drag & Drop** | `drag-drop.js` | Handles drag-and-drop reordering of categories and wildcards. |
| **Import/Export** | `import-export.ts` | Manages file I/O for YAML, ZIP, and Settings JSON files. |
| **Mindmap** | `mindmap.js` | Interactive Mind Elixir visualization and reactive Dual-Pane view. |
| **PWA** | `pwa.ts` | Service Worker registration, install prompt, and offline status banner. |
| **Settings** | `settings.ts` | Startup API key verification. |

## 💾 Data & State Patterns

### YAML Handling
The `data/initial-data.yaml` uses a **comment-based instruction format**.
```yaml
Category_Name: # instruction: Description of the category
   - wildcard1
```
> **IMPORTANT**: Use `YAML.parseDocument()` + `State.processYamlNode()` to preserve these. Simple `YAML.parse()` will lose them!

### State Proxy Pattern
The application uses a **Deep Proxy** pattern to manage state (`state.js`). This allows for direct mutation of the state object while capturing every change.

*   **`createDeepProxy`**: Wraps the data object and its nested objects recursively.
*   **`path`**: The proxy keeps track of the path to the current property (e.g., `wildcards.Characters.wildcards.0`), allowing for precise updates.
*   **`deepDiff`**: When navigating history (Undo/Redo), this helper calculates the minimal set of changes between two state snapshots.
*   **`state-patch`**: A custom event used to deliver a batch of granular changes to the UI, improving performance from $O(n)$ to $O(m)$ where $m$ is the number of changes.

**Rules**:
1.  **Mutate `State.wildcards` directly**. The proxy intercepts modification and triggers UI updates.
2.  **Do NOT manually manipulate the DOM for data changes** (e.g. adding a list item). Let the `UI` react.
3.  **Exception**: You MAY manipulate DOM for transient generic UI states (e.g. toggling a detail open/close) to avoid expensive re-renders.

### Persistent Logging (IndexedDB)
API logs are stored persistently in the browser's IndexedDB (`wildcards_db` > `api_logs`).
*   **Access**: Use the `Logger` module (`js/logger.js`) for all log operations.
*   **Persistence**: Logs survive reloads and are automatically pruned (default 5000 entries).

## 🖥️ UI Architecture

*   **Granular Updates**: The UI responds to specific property changes (e.g., updating a single wildcard chip) rather than re-rendering entire categories whenever possible.
*   **DOM Replacement**: For complex changes or top-level category updates, `ui.js` may replace the corresponding DOM element. Full re-renders (`renderAll`) are reserved for structural changes like pinning.
*   **Animations**: Uses a specific DOM structure (`.accordion-wrapper` > `.accordion-inner`) to enable smooth CSS Grid-based transitions (`grid-template-rows`) for category expansion and collapse.
*   **State Preservation**: To prevent the UI from resetting, `ui.js` preserves the `open` state of `<details>` elements.
*   **Full Initial Render**: Categories are rendered into a `DocumentFragment` on load and patched incrementally on state mutations.
*   **View Modes**: Supports **List**, **Mindmap**, and **Dual Pane** views.

## 🔑 Security & API
*   **Storage**: API keys are stored in `localStorage` (encrypted) or memory only.
*   **No Hardcoding**: Never put keys in code.
*   **Settings**: managed via `config.js` and the settings panel.

## 📚 Documentation
*   Update `README.md` if features change.
