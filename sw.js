// Service Worker for AI-Powered Wildcard Generator (Vite Bundled Build)

const CACHE_VERSION = 'v3';
const CACHE_NAME = `wildcards-static-${CACHE_VERSION}`;
const DYNAMIC_CACHE_NAME = `wildcards-dynamic-${CACHE_VERSION}`;
const MAX_DYNAMIC_ITEMS = 80;

const LOCAL_ASSETS = [
    './',
    './index.html',
    './assets/manifest.json',
    './assets/pwa-192x192.png',
    './assets/pwa-512x512.png',
    './data/initial-data.yaml',
    './vendor/mind-elixir/MindElixir.js',
    './vendor/mind-elixir/style.css'
];

const OPTIONAL_FONT_ASSETS = [
    'https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap'
];

async function enforceCacheSizeLimit(cacheName, maxItems) {
    try {
        const cache = await caches.open(cacheName);
        const keys = await cache.keys();
        const excess = keys.length - maxItems;
        for (let i = 0; i < excess; i++) {
            await cache.delete(keys[i]);
        }
    } catch (error) {
        console.error(`[SW] Failed to enforce cache size limit for ${cacheName}:`, error);
    }
}

const manageStorage = async () => {
    if (navigator.storage && navigator.storage.estimate) {
        try {
            const estimate = await navigator.storage.estimate();
            if (!estimate.quota) return;
            const usagePercent = (estimate.usage / estimate.quota) * 100;
            if (usagePercent > 80) {
                console.warn(`Storage usage at ${usagePercent.toFixed(2)}%. Clearing dynamic cache.`);
                await caches.delete(DYNAMIC_CACHE_NAME);
            }
        } catch (e) {
            console.error('Storage estimation failed', e);
        }
    }
};

self.addEventListener('install', event => {
    event.waitUntil(
        caches.open(CACHE_NAME)
            .then(async cache => {
                await cache.addAll(LOCAL_ASSETS);
                await Promise.allSettled(OPTIONAL_FONT_ASSETS.map(url => cache.add(url)));
            })
            .then(() => self.skipWaiting())
    );
});

self.addEventListener('activate', event => {
    event.waitUntil(
        caches.keys().then(keys =>
            Promise.all(keys.filter(k => k !== CACHE_NAME && k !== DYNAMIC_CACHE_NAME).map(k => caches.delete(k)))
        ).then(() => self.clients.claim())
    );
});

self.addEventListener('fetch', event => {
    const url = new URL(event.request.url);

    // Network-first for LLM API endpoints (never intercept Google Fonts as API)
    if (url.hostname === 'generativelanguage.googleapis.com' ||
        url.hostname.includes('openrouter.ai') ||
        url.hostname.includes('api.groq.com') ||
        url.pathname.includes('/api/')) {
        event.respondWith(
            fetch(event.request)
                .catch(() => new Response(JSON.stringify({ error: 'Offline - API unavailable' }), {
                    status: 503,
                    headers: { 'Content-Type': 'application/json' }
                }))
        );
        return;
    }

    if (event.request.method !== 'GET' || !url.protocol.startsWith('http')) {
        return;
    }

    // Network-first for HTML navigation so rebuilt Vite asset hashes load immediately when online
    if (event.request.mode === 'navigate') {
        event.respondWith(
            fetch(event.request)
                .then(response => {
                    if (response.ok) {
                        const clone = response.clone();
                        caches.open(CACHE_NAME).then(cache => cache.put('./index.html', clone));
                    }
                    return response;
                })
                .catch(async () => (await caches.match('./index.html')) || new Response('Offline', { status: 503 }))
        );
        return;
    }

    // Cache-first only for immutable content-hashed Vite bundles; network-first for unhashed local assets (YAML, manifest, vendor)
    const isHashedBundle = url.origin === self.location.origin && /\/assets\/.+-[A-Za-z0-9_-]{8,}\.(js|css|woff2?)$/i.test(url.pathname);

    if (isHashedBundle) {
        event.respondWith(
            caches.match(event.request)
                .then(cached => cached || fetch(event.request)
                    .then(response => {
                        if (response.ok) {
                            const clone = response.clone();
                            caches.open(DYNAMIC_CACHE_NAME).then(async cache => {
                                await cache.put(event.request, clone);
                                await enforceCacheSizeLimit(DYNAMIC_CACHE_NAME, MAX_DYNAMIC_ITEMS);
                                await manageStorage();
                            });
                        }
                        return response;
                    })
                    .catch(() => new Response('Offline', { status: 503, statusText: 'Service Unavailable' }))
                )
        );
        return;
    }

    event.respondWith(
        fetch(event.request)
            .then(response => {
                if (response.ok) {
                    const clone = response.clone();
                    caches.open(DYNAMIC_CACHE_NAME).then(async cache => {
                        await cache.put(event.request, clone);
                        await enforceCacheSizeLimit(DYNAMIC_CACHE_NAME, MAX_DYNAMIC_ITEMS);
                        await manageStorage();
                    });
                }
                return response;
            })
            .catch(async () => (await caches.match(event.request)) || new Response('Offline', { status: 503, statusText: 'Service Unavailable' }))
    );
});

self.addEventListener('message', async (event) => {
    const replyPort = event.ports && event.ports[0];
    if (!event.data || !replyPort) return;

    if (event.data.type === 'GET_STORAGE_INFO') {
        try {
            if (navigator.storage && navigator.storage.estimate) {
                const estimate = await navigator.storage.estimate();
                replyPort.postMessage({
                    usage: estimate.usage,
                    quota: estimate.quota,
                    usageDetails: estimate.usageDetails
                });
            } else {
                replyPort.postMessage({ error: 'Storage API not supported' });
            }
        } catch (error) {
            replyPort.postMessage({ error: error.message });
        }
    } else if (event.data.type === 'CLEAR_DYNAMIC_CACHE') {
        try {
            await caches.delete(DYNAMIC_CACHE_NAME);
            replyPort.postMessage({ success: true });
        } catch (error) {
            replyPort.postMessage({ error: error.message });
        }
    }
});
