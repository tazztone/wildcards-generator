import { test, expect } from '@playwright/test';

test.describe('API Logic Tests', () => {

    test.beforeEach(async ({ page }) => {
        await page.goto('/');
        // Wait for Api to be exposed
        await page.waitForFunction(() => typeof window.Api !== 'undefined');
    });

    // ... existing _prepareRequest and _parseResponse tests ...
    test('should prepare request correctly for Gemini', async ({ page }) => {
        await page.evaluate(() => {
            document.body.innerHTML = `
                <select id="api-endpoint"><option value="gemini" selected>Gemini</option></select>
                <input id="gemini-api-key" value="test-key">
                <input id="gemini-model-name" value="gemini-1.5-flash">
            `;
            const result = window.Api._prepareRequest('System Prompt', 'User Prompt');
            if (!result.url.includes('generativelanguage.googleapis.com')) throw new Error('Wrong URL for Gemini');
            if (result.headers['x-goog-api-key'] !== 'test-key') throw new Error('API Key missing in headers');
            if (result.payload.contents[0].parts[0].text !== 'System Prompt') throw new Error('System prompt missing');
        });
    });

    test('should prepare request correctly for OpenRouter', async ({ page }) => {
        await page.evaluate(() => {
            document.body.innerHTML = `
                <select id="api-endpoint"><option value="openrouter" selected>OpenRouter</option></select>
                <input id="openrouter-api-key" value="sk-or-test">
                <input id="openrouter-model-name" value="openai/gpt-4">
            `;
            const result = window.Api._prepareRequest('System', 'User');
            if (result.url !== 'https://openrouter.ai/api/v1/chat/completions') throw new Error('Wrong URL for OpenRouter');
            if (result.headers['Authorization'] !== 'Bearer sk-or-test') throw new Error('Auth header missing');
            if (result.payload.model !== 'openai/gpt-4') throw new Error('Wrong model');
            if (result.payload.response_format.type !== 'json_object') throw new Error('Missing JSON format');
        });
    });

    test('should prepare request correctly for Custom API', async ({ page }) => {
        await page.evaluate(() => {
            document.body.innerHTML = `
                <select id="api-endpoint"><option value="custom" selected>Custom</option></select>
                <input id="custom-api-url" value="http://localhost:1234/v1">
                <input id="custom-api-key" value="custom-key">
                <input id="custom-model-name" value="llama-local">
            `;
            const result = window.Api._prepareRequest('System', 'User');
            if (result.url !== 'http://localhost:1234/v1/chat/completions') throw new Error('Wrong URL for Custom API');
            if (result.headers['Authorization'] !== 'Bearer custom-key') throw new Error('Auth header missing');
            if (result.payload.model !== 'llama-local') throw new Error('Wrong model');
        });
    });

    test('should parse Gemini response correctly', async ({ page }) => {
        const result = await page.evaluate(() => {
            document.body.innerHTML = `<select id="api-endpoint"><option value="gemini" selected>Gemini</option></select>`;
            const mockResponse = {
                candidates: [{
                    content: {
                        parts: [{ text: JSON.stringify(["item1", "item2"]) }]
                    }
                }]
            };
            return window.Api._parseResponse(mockResponse);
        });
        expect(result).toEqual(["item1", "item2"]);
    });

    test('should parse OpenRouter response correctly (JSON string)', async ({ page }) => {
        const result = await page.evaluate(() => {
            document.body.innerHTML = `<select id="api-endpoint"><option value="openrouter" selected>OpenRouter</option></select>`;
            const mockResponse = {
                choices: [{
                    message: {
                        content: JSON.stringify({ wildcards: ["item1", "item2"] })
                    }
                }]
            };
            return window.Api._parseResponse(mockResponse);
        });
        expect(result).toEqual(["item1", "item2"]);
    });

    test('should parse OpenRouter response correctly (Markdown code block)', async ({ page }) => {
        const result = await page.evaluate(() => {
            document.body.innerHTML = `<select id="api-endpoint"><option value="openrouter" selected>OpenRouter</option></select>`;
            const mockResponse = {
                choices: [{
                    message: {
                        content: "Here is the JSON:\n```json\n[\"itemA\", \"itemB\"]\n```"
                    }
                }]
            };
            return window.Api._parseResponse(mockResponse);
        });
        expect(result).toEqual(["itemA", "itemB"]);
    });

    test('should extract partial data from truncated Gemini response', async ({ page }) => {
        const result = await page.evaluate(() => {
            document.body.innerHTML = `<select id="api-endpoint"><option value="gemini" selected>Gemini</option></select>`;
            const mockResponse = {
                candidates: [{
                    content: {
                        parts: [{ text: "[\"item1\", \"item2\", " }]
                    }
                }]
            };
            return window.Api._parseResponse(mockResponse);
        });
        expect(result).toEqual(["item1", "item2"]);
    });

    test('should extract partial object from truncated OpenRouter response', async ({ page }) => {
        const result = await page.evaluate(() => {
            document.body.innerHTML = `<select id="api-endpoint"><option value="openrouter" selected>OpenRouter</option></select>`;
            const mockResponse = {
                choices: [{
                    message: {
                        content: '{"wildcards": ["w1", "w2", '
                    }
                }]
            };
            return window.Api._parseResponse(mockResponse);
        });
        expect(result).toEqual(["w1", "w2"]);
    });

    // --- New Tests for testConnection ---

    test('should handle API errors gracefully during connection test', async ({ page }) => {
        await page.evaluate(async () => {
            const originalFetch = window.fetch;
            window.fetch = async () => {
                return {
                    ok: false,
                    status: 401,
                    statusText: 'Unauthorized',
                    text: async () => 'Invalid API Key'
                };
            };

            document.body.innerHTML = `<select id="api-endpoint"><option value="openrouter" selected>OpenRouter</option></select>
                <input id="openrouter-api-key" value="bad-key">`;

            try {
                await window.Api.testConnection('openrouter');
                throw new Error('Should have failed');
            } catch (e) {
                // Modified error message for OpenRouter specific verification
                const validErrors = ['Request failed: 401', 'Invalid OpenRouter API Key', 'OpenRouter Auth Check Failed'];
                if (!validErrors.some(msg => e.message.includes(msg))) {
                    throw new Error('Wrong error message: ' + e.message);
                }
            } finally {
                window.fetch = originalFetch;
            }
        });
    });

    test('should test connection successfully for Gemini', async ({ page }) => {
        await page.evaluate(async () => {
            const originalFetch = window.fetch;
            window.fetch = async (url, options) => {
                if (url.includes('generativelanguage.googleapis.com') && options && options.headers && options.headers['x-goog-api-key'] === 'valid-key') {
                    return {
                        ok: true,
                        json: async () => ({ models: [{ name: 'gemini-1.5-flash' }] })
                    };
                }
                return { ok: false, status: 400 };
            };

            document.body.innerHTML = `
                <input id="gemini-api-key" value="valid-key">
            `;

            try {
                const models = await window.Api.testConnection('gemini');
                if (models.length !== 1 || models[0].name !== 'gemini-1.5-flash') throw new Error('Failed to parse models');
            } finally {
                window.fetch = originalFetch;
            }
        });
    });

    test('should test connection successfully for OpenRouter', async ({ page }) => {
        await page.evaluate(async () => {
            const originalFetch = window.fetch;
            window.fetch = async (url, options) => {
                // Mock /auth/key endpoint
                if (url === 'https://openrouter.ai/api/v1/auth/key') {
                    if (options.headers['Authorization'] === 'Bearer sk-test-key') {
                        return { ok: true, json: async () => ({}) };
                    }
                    return { ok: false, status: 401 };
                }

                // Mock /models endpoint
                if (url === 'https://openrouter.ai/api/v1/models') {
                    return {
                        ok: true,
                        json: async () => ({ data: [{ id: 'openai/gpt-4' }] })
                    };
                }
                return { ok: false, status: 400, text: async () => 'Not Found' };
            };

            // Set up DOM with API key
            document.body.innerHTML = `
                <input id="openrouter-api-key" value="sk-test-key">
            `;

            try {
                const models = await window.Api.testConnection('openrouter');
                if (models.length !== 1 || models[0].id !== 'openai/gpt-4') throw new Error('Failed to parse models');
            } finally {
                window.fetch = originalFetch;
            }
        });
    });

    test('should test connection successfully for Custom API', async ({ page }) => {
        await page.evaluate(async () => {
            const originalFetch = window.fetch;
            window.fetch = async (url, options) => {
                if (url === 'http://localhost:1234/models' && options.headers['Authorization'] === 'Bearer custom-key') {
                    return {
                        ok: true,
                        json: async () => ({ data: [{ id: 'local-model' }] })
                    };
                }
                return { ok: false, status: 400 };
            };

            document.body.innerHTML = `
                <input id="custom-api-url" value="http://localhost:1234">
                <input id="custom-api-key" value="custom-key">
            `;

            try {
                const models = await window.Api.testConnection('custom');
                if (models.length !== 1 || models[0].id !== 'local-model') throw new Error('Failed to parse models');
            } finally {
                window.fetch = originalFetch;
            }
        });
    });

    test('should throw error if Gemini key is missing', async ({ page }) => {
        await page.evaluate(async () => {
            document.body.innerHTML = `<input id="gemini-api-key" value="">`;
            try {
                await window.Api.testConnection('gemini');
                throw new Error('Should have failed');
            } catch (e) {
                if (e.message !== 'Gemini API key not provided.') throw new Error('Wrong error: ' + e.message);
            }
        });
    });

    test('should throw error if Custom URL is missing', async ({ page }) => {
        await page.evaluate(async () => {
            document.body.innerHTML = `<input id="custom-api-url" value="">`;
            try {
                await window.Api.testConnection('custom');
                throw new Error('Should have failed');
            } catch (e) {
                if (e.message !== 'Custom API URL is not provided.') throw new Error('Wrong error: ' + e.message);
            }
        });
    });

    // --- New Tests for Error Classification and Retries ---

    test('should classify errors correctly via _getClassifiedError', async ({ page }) => {
        await page.evaluate(() => {
            const api = window.Api;
            const err401 = api._getClassifiedError(401, '{"error":{"message":"Invalid key"}}');
            if (!err401.message.includes('Authentication Error')) throw new Error('401 not classified');
            if (!err401.message.includes('Invalid key')) throw new Error('401 details missing');

            const err429 = api._getClassifiedError(429, 'Too many requests');
            if (!err429.message.includes('Rate Limit Exceeded')) throw new Error('429 not classified');

            const err503 = api._getClassifiedError(503, 'Overloaded');
            if (!err503.message.includes('Service Unavailable')) throw new Error('503 not classified');
        });
    });

    test('should retry on 429 and eventually succeed', async ({ page }) => {
        // We use a shorter timeout for the test to avoid waiting too long
        await page.evaluate(async () => {
            const originalFetch = window.fetch;
            let callCount = 0;

            // Mocking setTimeout to speed up the test
            const originalTimeout = window.setTimeout;
            window.setTimeout = (fn, delay) => {
                return originalTimeout(fn, 0);
            };

            window.fetch = async () => {
                callCount++;
                if (callCount < 3) {
                    return {
                        ok: false,
                        status: 429,
                        headers: new Map([['Retry-After', '1']]),
                        text: async () => 'Rate Limited'
                    };
                }
                return {
                    ok: true,
                    json: async () => ({ choices: [{ message: { content: '["success"]' } }] })
                };
            };

            document.body.innerHTML = `
                <select id="api-endpoint"><option value="openrouter" selected>OpenRouter</option></select>
                <input id="openrouter-api-key" value="test">
                <input id="openrouter-model-name" value="test">
            `;

            try {
                const result = await window.Api._makeRequest('Sys', 'User');
                if (callCount !== 3) throw new Error('Expected 3 calls, got ' + callCount);
                const parsed = window.Api._parseResponse(result.result);
                if (parsed[0] !== 'success') throw new Error('Wrong result');
            } finally {
                window.fetch = originalFetch;
                window.setTimeout = originalTimeout;
            }
        });
    });

    test('should retry on 503 and eventually fail after max retries', async ({ page }) => {
        test.setTimeout(10000);
        await page.evaluate(async () => {
            const originalFetch = window.fetch;
            let callCount = 0;
            const originalTimeout = window.setTimeout;
            window.setTimeout = (fn) => originalTimeout(fn, 0);

            window.fetch = async () => {
                callCount++;
                return {
                    ok: false,
                    status: 503,
                    headers: new Map(),
                    text: async () => 'Service Unavailable'
                };
            };

            document.body.innerHTML = `
                <select id="api-endpoint"><option value="openrouter" selected>OpenRouter</option></select>
                <input id="openrouter-api-key" value="test">
                <input id="openrouter-model-name" value="test">
            `;

            try {
                await window.Api._makeRequest('Sys', 'User');
                throw new Error('Should have failed');
            } catch (e) {
                if (callCount !== 4) throw new Error('Expected 4 attempts (1 initial + 3 retries), got ' + callCount);
                if (!e.message.includes('Service Unavailable')) throw new Error('Wrong error message: ' + e.message);
            } finally {
                window.fetch = originalFetch;
                window.setTimeout = originalTimeout;
            }
        });
    });

    test('should handle Logger.clear failure in clearLogs', async ({ page }) => {
        await page.evaluate(async () => {
            const originalLoggerClear = window.Logger.clear;
            const originalConsoleError = console.error;
            let errorLogs = [];

            console.error = (...args) => {
                errorLogs.push(args);
            };

            window.Logger.clear = () => Promise.reject(new Error('Clear Failed'));

            try {
                window.Api.clearLogs();
                // Since clearLogs does not return the promise and is fire-and-forget,
                // we need to wait briefly for the microtask queue to clear
                await new Promise(resolve => setTimeout(resolve, 0));

                if (errorLogs.length === 0) throw new Error('console.error was not called');
                if (!errorLogs[0][0].includes('Failed to clear logs:')) throw new Error('Unexpected error message: ' + errorLogs[0][0]);
            } finally {
                window.Logger.clear = originalLoggerClear;
                console.error = originalConsoleError;
            }
        });
    });

    test('should handle logRequest persistence failure without crashing', async ({ page }) => {
        await page.evaluate(async () => {
            const originalLogRequest = window.Logger.logRequest;
            const originalConsoleError = console.error;
            let loggedError = null;
            let loggedMessage = null;

            try {
                // Mock Logger.logRequest to reject
                window.Logger.logRequest = async () => {
                    throw new Error('Simulated database error');
                };

                // Capture console.error
                console.error = (msg, err) => {
                    loggedMessage = msg;
                    loggedError = err;
                };

                // This shouldn't throw an unhandled rejection, but we await a tick
                // to let the catch block fire since it's fire-and-forget.
                const resultId = window.Api.logRequest('http://test.com', { test: 1 }, { 'Authorization': 'Bearer test' });

                // Allow microtask queue to process the rejected promise
                await new Promise(resolve => setTimeout(resolve, 10));

                if (!resultId) throw new Error('Api.logRequest did not return an ID');
                if (loggedMessage !== 'Failed to persist log:') throw new Error('Wrong console.error message: ' + loggedMessage);
                if (loggedError.message !== 'Simulated database error') throw new Error('Wrong error object passed to console.error: ' + (loggedError && loggedError.message));

            } finally {
                // Restore mocks
                window.Logger.logRequest = originalLogRequest;
                console.error = originalConsoleError;
            }
        });
    });

    test('should log error when logResponse fails', async ({ page }) => {
        await page.evaluate(async () => {
            const originalLogResponse = window.Logger.logResponse;
            const originalConsoleError = console.error;
            let consoleErrorCalled = false;
            let consoleErrorMessage = '';

            try {
                window.Logger.logResponse = async () => {
                    throw new Error('Database Error');
                };

                console.error = (msg, err) => {
                    if (msg === 'Failed to update log:' && err.message === 'Database Error') {
                        consoleErrorCalled = true;
                    }
                    consoleErrorMessage = msg;
                };

                window.Api.logResponse('test-id', 'test-response');

                // logResponse is fire and forget, so we need a small delay to let the promise rejection handler run
                await new Promise(resolve => setTimeout(resolve, 50));

                if (!consoleErrorCalled) {
                    throw new Error('console.error was not called correctly. Last message: ' + consoleErrorMessage);
                }
            } finally {
                window.Logger.logResponse = originalLogResponse;
                console.error = originalConsoleError;
            }
        });
    });
});
