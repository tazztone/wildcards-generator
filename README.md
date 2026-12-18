# Wildcards Generator

[![Version](https://img.shields.io/badge/version-2.21-blue)](https://github.com/tazztone/wildcards-generator)
[![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6)](https://www.typescriptlang.org/)
[![Vite](https://img.shields.io/badge/Vite-bundled-646cff)](https://vite.dev/)
[![PWA](https://img.shields.io/badge/PWA-ready-green)](#)

A powerful, standalone Single Page Application (SPA) for organizing, managing, and AI-generating dynamic wildcard prompt libraries for image generation tools. Built with vanilla TypeScript/JavaScript and Vite — no UI framework, strict CSP-ready static bundle.

> **What are wildcards?** Wildcards are dynamic text lists (e.g., `__colors__`, `__styles__`) used to randomize prompts in Stable Diffusion, ComfyUI, and similar tools. This app lets you organize thousands of terms into a clean hierarchy and uses LLMs to generate new ideas automatically.

## Tech Stack

| Layer | Technology |
|---|---|
| Frontend | Vanilla TypeScript + ES Modules (no UI framework) |
| Bundler | Vite (`vite.config.mts`) with static asset copying & production CSP |
| Styling | Compiled Tailwind CSS v4 + `css/wildcards.css` glassmorphism theme |
| AI Integration | OpenRouter / Google Gemini / Groq / OpenAI-compatible APIs |
| Visualization | Mind Elixir (mindmap & reactive dual-pane view) |
| Data | In-browser localStorage + IndexedDB + bundled `yaml` & `jszip` |
| Testing | Vitest (unit) + Playwright (E2E) + ESLint + `tsc --noEmit` |

## Architecture

```
/
├── index.html                    # Single entry point (zero runtime CDN scripts)
├── vite.config.mts               # Vite build, Tailwind v4 plugin, production CSP
├── sw.js                         # Service Worker (network-first HTML, offline assets)
├── js/
│   ├── main.ts                   # Bootstrap and localhost test exports
│   ├── app.js                    # Main controller and event delegation
│   ├── state.ts                  # Reactive deep-proxy state, debounced save & history
│   ├── ui.js                     # DOM rendering facade with lazy category hydration
│   ├── ui/
│   │   ├── dialogs.ts            # Notifications, toasts, confirmation modals
│   │   ├── logs.ts               # API log viewer, cURL copy, log import/export
│   │   └── search.ts             # Lazy-aware search, highlighting & breadcrumbs
│   ├── api.ts                    # LLM API queue, cache & orchestration facade
│   ├── api/
│   │   ├── providers.ts          # Provider request builders, redaction & connection test
│   │   ├── response-parser.ts    # JSON parsing, partial recovery, schema conversion
│   │   └── benchmarks.ts         # 4-phase model benchmark runner
│   ├── config.ts                 # Configuration, defaults, and encrypted API keys
│   ├── crypto.ts                 # WebCrypto AES-GCM key storage (IndexedDB)
│   ├── logger.ts                 # Persistent IndexedDB API request logger
│   ├── schema-validator.ts       # Runtime JSON schema validator
│   ├── template-engine.ts        # Hybrid prompt template engine
│   ├── utils.ts                  # Sanitization (DOMPurify), debounce, helpers
│   └── modules/
│       ├── drag-drop.js          # Category & wildcard drag-and-drop
│       ├── import-export.ts      # YAML, ZIP, and Settings I/O
│       ├── mindmap.js            # Mind Elixir bidirectional & dual-pane view
│       ├── pwa.ts                # Service Worker registration & install prompt
│       └── settings.ts           # Startup API verification
├── tests/
│   ├── unit/                     # Fast Vitest unit tests
│   └── *.spec.js                 # Playwright E2E tests
├── docs/
│   ├── DEVELOPER_GUIDE.md        # Architecture deep-dive and developer guidelines
│   ├── TESTING.md                # Test suite instructions
│   └── LLM_API_docs.md           # OpenRouter API reference
└── assets/
```

Every category has a persistent `_id` so that metadata and tags survive drag-and-drop reorganization. The template engine performs a two-stage semantic analysis (heuristics + AI) to classify category roles (Subject, Location, Style, Modifier) and generate cohesive combinatorial prompts.

## Key Features

- **Hierarchical organization** — unlimited nested folders with drag-and-drop reordering
- **AI generation** — context-aware generation using the full folder path as prompt context; supports OpenRouter, Gemini, and local models (LM Studio / Ollama)
- **3 view modes** — List, Mindmap (Mind Elixir), Dual Pane
- **Hybrid template engine** — semantic category analysis generates structured, natural combinatorial prompts
- **Batch operations** — bulk generate, bulk delete, select-all across the hierarchy
- **Deduplication** — visual duplicate finder with "Keep Shortest / Keep Longest" cleanup
- **Import / Export** — YAML per-category, full ZIP archive preserving folder structure, config backup
- **Undo / Redo** — snapshot history with `deepDiff`-based granular DOM patching
- **PWA** — offline capable, installable

## Quick Start

```bash
git clone https://github.com/tazztone/wildcards-generator.git
cd wildcards-generator
npm install
npm run dev
# → http://localhost:3000
```

To enable AI generation, open **Global Settings** and configure an API provider (OpenRouter recommended — access to hundreds of models with a single key).

## Ecosystem

This app is the **expansion** half of the wildcard workflow. Use [wildcards-gen](https://github.com/tazztone/wildcards-gen) to generate structured skeleton YAML files, then import them here for AI-powered population.

## Documentation

- **[Architecture & Developer Guide](docs/DEVELOPER_GUIDE.md)**
- **[Testing](docs/TESTING.md)**
- **[LLM API Reference](docs/LLM_API_docs.md)**

## Contributing

Contributions are welcome. Converting to a framework is not a goal — the project intentionally stays vanilla and lightweight. See [DEVELOPER_GUIDE.md](docs/DEVELOPER_GUIDE.md) for strict architectural rules.
