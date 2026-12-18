// @ts-check
const { test, expect } = require('./fixtures');

test.describe('Audit Remediation & Security Regressions', () => {
    test('API keys are never written to plaintext config localStorage and legacy leaks are scrubbed', async ({ page }) => {
        const result = await page.evaluate(async () => {
            window.Config.GEMINI_API_KEY = 'AIzaSyTestSecretKey12345';
            window.Config.OPENROUTER_API_KEY = 'sk-or-v1-testsecret12345';
            window.Config.GROQ_API_KEY = 'gsk_testsecret12345';
            window.Config.CUSTOM_API_KEY = 'custom-secret-12345';

            window.saveConfig();
            const savedAfterSave = JSON.parse(localStorage.getItem('wildcardGeneratorConfig_v1') || '{}');

            // Simulate legacy leaked key in localStorage and verify loadConfig scrubs it
            const legacyLeaked = {
                ...savedAfterSave,
                GEMINI_API_KEY: 'leaked-legacy-key',
                OPENROUTER_API_KEY: 'leaked-legacy-or'
            };
            localStorage.setItem('wildcardGeneratorConfig_v1', JSON.stringify(legacyLeaked));

            await window.loadConfig();
            const savedAfterLoad = JSON.parse(localStorage.getItem('wildcardGeneratorConfig_v1') || '{}');

            return { savedAfterSave, savedAfterLoad };
        });

        expect(result.savedAfterSave.GEMINI_API_KEY).toBeUndefined();
        expect(result.savedAfterSave.OPENROUTER_API_KEY).toBeUndefined();
        expect(result.savedAfterSave.GROQ_API_KEY).toBeUndefined();
        expect(result.savedAfterSave.CUSTOM_API_KEY).toBeUndefined();

        expect(result.savedAfterLoad.GEMINI_API_KEY).toBeUndefined();
        expect(result.savedAfterLoad.OPENROUTER_API_KEY).toBeUndefined();
    });

    test('Api.logRequest masks both Authorization and x-goog-api-key headers', async ({ page }) => {
        const storedHeaders = await page.evaluate(async () => {
            await window.Logger.clear();
            window.Api.logRequest(
                'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent',
                { contents: [] },
                {
                    'Content-Type': 'application/json',
                    'x-goog-api-key': 'AIzaSyRealGeminiSecretKey99999',
                    'Authorization': 'Bearer sk-or-v1-realopenroutersecret'
                }
            );

            // Allow fire-and-forget IndexedDB write to complete
            await new Promise(r => setTimeout(r, 150));
            const logs = await window.Logger.getRecent(5);
            return logs[0]?.headers || null;
        });

        expect(storedHeaders).not.toBeNull();
        expect(storedHeaders['x-goog-api-key']).not.toContain('AIzaSyRealGemini');
        expect(storedHeaders['x-goog-api-key']).toContain('****');
        expect(storedHeaders['Authorization']).not.toContain('realopenrouter');
        expect(storedHeaders['Authorization']).toContain('****');
    });

    test('Log Viewer and Breadcrumbs escape XSS payloads and avoid inline onclick handlers', async ({ page }) => {
        const check = await page.evaluate(async () => {
            window.__xssTriggered = false;
            await window.Logger.clear();
            await window.Logger.logRequest({
                id: 'xss-log-1',
                createdAt: Date.now(),
                startTime: performance.now(),
                timestamp: '2026-01-01T00:00:00Z',
                url: "https://example.com/'><img src=x onerror=window.__xssTriggered=true>",
                headers: { 'X-Test': '<img src=x onerror="window.__xssTriggered=true">' },
                payload: { prompt: '<script>window.__xssTriggered=true</script><img src=x onerror="window.__xssTriggered=true">' },
                response: '<img src=x onerror="window.__xssTriggered=true">',
                status: 'error',
                error: '<img src=x onerror="window.__xssTriggered=true">',
                duration: 10
            });

            await window.UI.renderLogs();
            const logsContainer = document.getElementById('api-logs-container');
            const hasInlineOnclick = !!logsContainer.querySelector('[onclick]');
            const hasInjectedImg = !!logsContainer.querySelector('img');
            const hasCurlBtn = !!logsContainer.querySelector('.copy-log-curl-btn[data-id="xss-log-1"]');
            const hasRespBtn = !!logsContainer.querySelector('.copy-log-resp-btn[data-id="xss-log-1"]');

            window.UI.renderBreadcrumbs('Safe/Evil" onmouseover="window.__xssTriggered=true/<img src=x onerror=window.__xssTriggered=true>');
            const bc = document.getElementById('breadcrumbs-bar');
            const bcInjectedImg = !!bc?.querySelector('img');
            const bcInjectedAttr = !!bc?.querySelector('[onmouseover]');

            return {
                xssTriggered: window.__xssTriggered,
                hasInlineOnclick,
                hasInjectedImg,
                hasCurlBtn,
                hasRespBtn,
                bcInjectedImg,
                bcInjectedAttr
            };
        });

        expect(check.xssTriggered).toBe(false);
        expect(check.hasInlineOnclick).toBe(false);
        expect(check.hasInjectedImg).toBe(false);
        expect(check.hasCurlBtn).toBe(true);
        expect(check.hasRespBtn).toBe(true);
        expect(check.bcInjectedImg).toBe(false);
        expect(check.bcInjectedAttr).toBe(false);
    });

    test('YAML export escapes special characters, strips _id, and _deepMerge blocks prototype pollution', async ({ page }) => {
        const res = await page.evaluate(async () => {
            const sample = {
                _id: 'cat_internal_123',
                instruction: 'Line 1\nLine 2',
                'Style: Neon #1': {
                    _id: 'sub_internal_456',
                    wildcards: [
                        'red: blue # comment',
                        'quote "test" value',
                        '[bracketed item]',
                        'true'
                    ]
                }
            };

            const yamlText = window.ImportExport._buildExportYaml(sample);
            const YAML = await import('https://cdn.jsdelivr.net/npm/yaml@2.8.2/browser/index.js');
            const doc = YAML.parseDocument(yamlText);
            const parsed = doc.toJS();

            // Prototype pollution test
            const target = {};
            const malicious = JSON.parse('{"__proto__":{"polluted":"yes"},"safe":{"wildcards":["ok"]}}');
            window.ImportExport._deepMerge(target, malicious);

            return {
                yamlText,
                parsed,
                parseErrors: doc.errors.length,
                polluted: ({}).polluted === 'yes',
                safeMerged: target.safe?.wildcards?.[0] === 'ok'
            };
        });

        expect(res.parseErrors).toBe(0);
        expect(res.yamlText).not.toContain('_id:');
        expect(res.parsed['Style: Neon #1']).toEqual([
            'red: blue # comment',
            'quote "test" value',
            '[bracketed item]',
            'true'
        ]);
        expect(res.polluted).toBe(false);
        expect(res.safeMerged).toBe(true);
    });

    test('Mindmap transform preserves hidden wildcards, category names, and _id when showWildcards is false', async ({ page }) => {
        const roundTrip = await page.evaluate(() => {
            const original = {
                Animals: {
                    _id: 'cat_animals_1',
                    instruction: 'Wild creatures',
                    Birds: {
                        _id: 'cat_birds_2',
                        wildcards: ['eagle', 'falcon', 'owl']
                    }
                }
            };

            const prevShow = window.Mindmap.showWildcards;
            window.Mindmap.showWildcards = false;
            try {
                const mindData = window.Mindmap.transformToMindElixir(original);
                // Simulate renaming Animals -> Fauna while wildcards are hidden
                mindData.nodeData.children[0].topic = 'Fauna';
                const back = window.Mindmap.transformFromMindElixir(mindData, original);
                return back;
            } finally {
                window.Mindmap.showWildcards = prevShow;
            }
        });

        expect(roundTrip.Fauna).toBeDefined();
        expect(roundTrip.Fauna._id).toBe('cat_animals_1');
        expect(roundTrip.Fauna.instruction).toBe('Wild creatures');
        expect(roundTrip.Fauna.Birds).toBeDefined();
        expect(roundTrip.Fauna.Birds._id).toBe('cat_birds_2');
        expect(roundTrip.Fauna.Birds.wildcards).toEqual(['eagle', 'falcon', 'owl']);
    });
});
