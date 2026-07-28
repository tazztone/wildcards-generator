// @ts-nocheck
import { Config } from './config.js';
import { Logger } from './logger.js';
import { validate } from './schema-validator.js';
import { ROLE_DESCRIPTIONS } from './state.js';
import { deepClone } from './utils.js';

// TODO: Add request caching layer for identical prompts to reduce API costs
// TODO: Add support for request queuing with configurable concurrency limits
// TODO: Create provider abstraction layer to simplify adding new LLM providers

export const Api = {
    activeController: null,
    // requestLogs: [], // Removed in favor of persistent Logger

    _requestQueue: [],
    _activeRequests: 0,
    _requestCache: new Map(),

    _enqueueRequest(taskFn, abortSignal) {
        return new Promise((resolve, reject) => {
            const task = {
                taskFn,
                abortSignal,
                resolve,
                reject
            };
            this._requestQueue.push(task);
            this._processQueue();
        });
    },

    _processQueue() {
        const limit = Config.MAX_CONCURRENT_API_REQUESTS || 3;
        while (this._activeRequests < limit && this._requestQueue.length > 0) {
            const { taskFn, abortSignal, resolve, reject } = this._requestQueue.shift();

            if (abortSignal && abortSignal.aborted) {
                reject(new Error("Request timed out or was aborted."));
                continue;
            }

            this._activeRequests++;
            taskFn()
                .then(resolve)
                .catch(reject)
                .finally(() => {
                    this._activeRequests--;
                    this._processQueue();
                });
        }
    },

    _generateCacheKey(globalPrompt, userPrompt, config) {
        const provider = Config.API_ENDPOINT || 'openrouter';
        let model = '';
        if (provider === 'gemini') model = Config.MODEL_NAME_GEMINI;
        else if (provider === 'openrouter') model = Config.MODEL_NAME_OPENROUTER;
        else if (provider === 'groq') model = Config.MODEL_NAME_GROQ;
        else if (provider === 'custom') model = Config.MODEL_NAME_CUSTOM;

        const configParts = {
            temperature: Config.MODEL_TEMPERATURE,
            max_tokens: Config.MODEL_MAX_TOKENS,
            top_p: Config.MODEL_TOP_P,
            top_k: Config.MODEL_TOP_K,
            seed: Config.MODEL_SEED,
            responseMimeType: config?.responseMimeType || '',
            responseSchema: config?.responseSchema ? JSON.stringify(config.responseSchema) : ''
        };

        return JSON.stringify({
            provider,
            model,
            globalPrompt,
            userPrompt,
            configParts
        });
    },

    _enforceCacheLimit() {
        const maxSize = Config.API_CACHE_MAX_SIZE || 50;
        if (this._requestCache.size > maxSize) {
            const oldestKey = this._requestCache.keys().next().value;
            this._requestCache.delete(oldestKey);
        }
    },

    logRequest(url, payload, headers) {
        const logEntry = {
            id: Date.now() + Math.random().toString(36).substr(2, 5),
            createdAt: Date.now(),
            timestamp: new Date().toLocaleTimeString(),
            url,
            payload: deepClone(payload), // Deep copy to avoid mutations
            headers: { ...headers },
            status: 'pending',
            response: null,
            error: null,
            duration: 0,
            startTime: performance.now()
        };
        // Obfuscate API keys in headers
        if (logEntry.headers.Authorization) {
            logEntry.headers.Authorization = 'Bearer ****' + logEntry.headers.Authorization.slice(-4);
        }
        // Obfuscate key in URL for Gemini
        logEntry.url = logEntry.url.replace(/key=[^&]+/, 'key=****');

        // Fire and forget - don't await persistence
        Logger.logRequest(logEntry).catch(e => console.error("Failed to persist log:", e));

        return logEntry.id;
    },

    logResponse(id, response, error = null) {
        // Fire and forget
        Logger.logResponse(id, response, error).catch(e => console.error("Failed to update log:", e));
    },

    getLogs() {
        // specific view logic should use Logger.getRecent() directly
        return [];
    },

    clearLogs() {
        Logger.clear().catch(e => console.error("Failed to clear logs:", e));
    },

    /**
     * Standard recursive retry wrapper around the fetch call with exponential backoff.
     */
    async _fetchWithRetry(url, options, payload = null, maxRetries = 3, attempt = 0, logHook = null) {
        if (!navigator.onLine) {
            throw new Error("No internet connection detected. Please check your network and try again.");
        }

        let logId = null;
        if (logHook && payload) {
            logId = logHook.logRequest(url, payload, options.headers);
        }

        try {
            const res = await fetch(url, options);

            if (res.ok) {
                return { ok: true, res, logId };
            }

            let lastText = "";
            try {
                if (typeof res.clone === 'function') {
                    lastText = await res.clone().text();
                } else if (typeof res.text === 'function') {
                    lastText = await res.text();
                }
            } catch (e){}

            if (logHook && logId) {
                logHook.logResponse(logId, lastText, `HTTP ${res.status}`);
            }

            // Only retry on 429 (Rate Limit) or 503 (Service Unavailable)
            if (attempt < maxRetries && (res.status === 429 || res.status === 503)) {
                let delay = Math.pow(2, attempt) * 1000;

                // Respect Retry-After header if present
                const retryAfter = res.headers.get('Retry-After');
                if (retryAfter) {
                    const seconds = parseInt(retryAfter);
                    if (!isNaN(seconds)) delay = seconds * 1000;
                    else {
                        const date = new Date(retryAfter);
                        if (!isNaN(date.getTime())) delay = Math.max(0, date.getTime() - Date.now());
                    }
                }

                console.warn(`API request failed with ${res.status}. Retrying in ${delay}ms... (Attempt ${attempt + 1}/${maxRetries})`);
                await new Promise(resolve => setTimeout(resolve, delay));
                return this._fetchWithRetry(url, options, payload, maxRetries, attempt + 1, logHook);
            }

            return { ok: false, res, logId, status: res.status, text: lastText };
        } catch (error) {
            if (error.name === 'AbortError') throw error;
            console.error(`Attempt ${attempt + 1} failed:`, error);

            if (logHook && logId) {
                logHook.logResponse(logId, error.message, 'Fetch Error');
            }

            if (attempt >= maxRetries) throw error;

            const delay = Math.pow(2, attempt) * 1000;
            await new Promise(resolve => setTimeout(resolve, delay));
            return this._fetchWithRetry(url, options, payload, maxRetries, attempt + 1, logHook);
        }
    },

    async _makeRequest(globalPrompt, userPrompt, generationConfig, abortPrevious = true) {
        if (abortPrevious && this.activeController) this.activeController.abort();
        const controller = new AbortController();
        if (abortPrevious) this.activeController = controller;

        const cacheKey = this._generateCacheKey(globalPrompt, userPrompt, generationConfig);
        if (Config.ENABLE_PROMPT_CACHING && this._requestCache.has(cacheKey)) {
            const cachedResult = this._requestCache.get(cacheKey);
            const clonedResult = deepClone(cachedResult);
            if (clonedResult.result && clonedResult.result.usage) {
                clonedResult.result.usage.cached = true;
                clonedResult.result.usage.cost = 0;
            }
            console.log("[Api] Cache hit for prompt:", userPrompt);
            return clonedResult;
        }

        return this._enqueueRequest(async () => {
            try {
                const { url, payload, headers } = this._prepareRequest(globalPrompt, userPrompt, generationConfig);
                const makeRequest = async (currentPayload) => {
                    const options = {
                        method: 'POST',
                        headers,
                        body: JSON.stringify(currentPayload),
                        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30000)])
                    };

                    const fetchResult = await this._fetchWithRetry(url, options, currentPayload, 3, 0, this);
                    if (fetchResult.ok) {
                        const json = await fetchResult.res.json();
                        if (fetchResult.logId) this.logResponse(fetchResult.logId, json);
                        return { ok: true, json };
                    }
                    return fetchResult; // has ok: false, status, text
                };

                let reqResult = await makeRequest(payload);

                // Retry for LMStudio/OpenAI strictness
                if (!reqResult.ok && reqResult.status === 400 && payload.response_format) {
                    const errText = reqResult.text;
                    if (errText.includes("must be 'json_schema' or 'text'")) {
                        console.warn("LMStudio strict JSON mode detected, retrying with json_schema...");
                        const schema = this._constructJsonSchema(generationConfig);
                        payload.response_format = { type: "json_schema", json_schema: schema };
                        reqResult = await makeRequest(payload);
                    } else if (errText.includes('JSON mode') || errText.includes('not supported') || errText.includes('INVALID_ARGUMENT')) {
                        console.warn("JSON mode failed, retrying without response_format...");
                        delete payload.response_format;
                        reqResult = await makeRequest(payload);
                    }
                }

                if (!reqResult.ok) {
                    throw this._getClassifiedError(reqResult.status, reqResult.text);
                }

                const result = reqResult.json;
                const finalResult = { result, request: { url, headers, payload } };

                if (Config.ENABLE_PROMPT_CACHING) {
                    this._requestCache.set(cacheKey, deepClone(finalResult));
                    this._enforceCacheLimit();
                }

                return finalResult;
            } catch (error) {
                if (error.name === 'AbortError') throw new Error("Request timed out or was aborted.");
                console.error("Error calling LLM API:", error);
                throw error;
            } finally {
                if (abortPrevious && this.activeController === controller) this.activeController = null;
            }
        }, controller.signal);
    },

    /**
     * Make a streaming request to the LLM API with progress callbacks.
     * Uses SSE (Server-Sent Events) format to receive streamed responses.
     */
    async _makeStreamingRequest(globalPrompt, userPrompt, generationConfig, onProgress, abortPrevious = true) {
        if (abortPrevious && this.activeController) this.activeController.abort();
        const controller = new AbortController();
        if (abortPrevious) this.activeController = controller;

        const cacheKey = this._generateCacheKey(globalPrompt, userPrompt, generationConfig);
        if (Config.ENABLE_PROMPT_CACHING && this._requestCache.has(cacheKey)) {
            const cachedResult = this._requestCache.get(cacheKey);
            const clonedResult = deepClone(cachedResult);
            if (clonedResult.result && clonedResult.result.usage) {
                clonedResult.result.usage.cached = true;
                clonedResult.result.usage.cost = 0;
            }
            console.log("[Api] Cache hit (streaming) for prompt:", userPrompt);

            if (onProgress) {
                onProgress({
                    text: clonedResult.result.text,
                    elapsed: 0,
                    usage: clonedResult.result.usage
                });
            }

            return clonedResult;
        }

        return this._enqueueRequest(async () => {
            const startTime = Date.now();
            try {
                const { url, payload, headers } = this._prepareRequest(globalPrompt, userPrompt, generationConfig);
                payload.stream = true; // Enable streaming

                const makeStreamingRequest = async (currentPayload) => {
                    const options = {
                        method: 'POST',
                        headers,
                        body: JSON.stringify(currentPayload),
                        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(60000)])
                    };
                    const fetchResult = await this._fetchWithRetry(url, options, currentPayload, 3, 0, this);
                    if (fetchResult.ok) {
                        return { ok: true, body: fetchResult.res.body, logId: fetchResult.logId };
                    }
                    return fetchResult;
                };

                let reqResult = await makeStreamingRequest(payload);

                // Retry for LMStudio/OpenAI strictness (Streaming)
                if (!reqResult.ok && reqResult.status === 400 && payload.response_format) {
                    const errText = reqResult.text;
                    if (errText.includes("must be 'json_schema' or 'text'")) {
                        console.warn("LMStudio strict JSON mode detected (streaming), retrying with json_schema...");
                        const schema = this._constructJsonSchema(generationConfig);
                        payload.response_format = { type: "json_schema", json_schema: schema };
                        reqResult = await makeStreamingRequest(payload);
                    } else if (errText.includes('JSON mode') || errText.includes('not supported') || errText.includes('INVALID_ARGUMENT')) {
                        console.warn("JSON mode failed, retrying without response_format...");
                        delete payload.response_format;
                        reqResult = await makeStreamingRequest(payload);
                    }
                }

                if (!reqResult.ok) {
                    throw this._getClassifiedError(reqResult.status, reqResult.text);
                }

                // Parse SSE stream
                const reader = reqResult.body.getReader();
                const decoder = new TextDecoder();
                let accumulatedText = '';
                let buffer = '';
                let streamUsage = null;

                while (true) {
                    const { done, value } = await reader.read();
                    if (done) break;

                    buffer += decoder.decode(value, { stream: true });
                    const lines = buffer.split('\n');
                    buffer = lines.pop(); // Keep incomplete line in buffer

                    for (const line of lines) {
                        if (line.startsWith('data: ')) {
                            const data = line.slice(6).trim();
                            if (data === '[DONE]') continue;

                            try {
                                const parsed = JSON.parse(data);
                                if (parsed.usage) {
                                    streamUsage = parsed.usage;
                                }
                                // Handle both OpenRouter/OpenAI and Gemini formats
                                const content = parsed.choices?.[0]?.delta?.content ||
                                    parsed.candidates?.[0]?.content?.parts?.[0]?.text || '';
                                if (content) {
                                    accumulatedText += content;
                                    if (onProgress) {
                                        onProgress({
                                            text: accumulatedText,
                                            elapsed: Date.now() - startTime
                                        });
                                    }
                                }
                            } catch (e) {
                                console.debug("Failed to parse SSE chunk:", data, e);
                            }
                        }
                    }
                }

                const resultObj = { text: accumulatedText };
                if (streamUsage) {
                    resultObj.usage = streamUsage;
                }

                this.logResponse(reqResult.logId, resultObj);

                const finalResult = {
                    result: resultObj,
                    elapsed: Date.now() - startTime,
                    request: { url, headers, payload }
                };

                if (Config.ENABLE_PROMPT_CACHING) {
                    this._requestCache.set(cacheKey, deepClone(finalResult));
                    this._enforceCacheLimit();
                }

                return finalResult;
            } catch (error) {
                if (error.name === 'AbortError') throw new Error("Request timed out or was aborted.");
                console.error("Error calling LLM API (streaming):", error);
                throw error;
            } finally {
                if (abortPrevious && this.activeController === controller) this.activeController = null;
            }
        }, controller.signal);
    },

    async generateWildcards(globalPrompt, categoryPath, existingWords, customInstructions, systemPrompt, guidance = '', count = 20) {
        // TODO: Implement streaming response display for better UX during generation
        // TODO: Consider batching multiple small generation requests into one
        const readablePath = categoryPath.replace(/\//g, ' > ').replace(/_/g, ' ');
        const sysPrompt = globalPrompt.replace('{category}', readablePath).replace(/{count}/g, String(count));
        let userPrompt = `Category Path: '${readablePath}'\nExisting Wildcards: ${existingWords.slice(0, 50).join(', ')}\nCustom Instructions: "${customInstructions.trim()}"`;

        if (guidance) {
            userPrompt += `\n\nAd-hoc Guidance: "${guidance.trim()}"`;
        }

        const generationConfig = { responseMimeType: "application/json", responseSchema: { type: "ARRAY", items: { type: "STRING" } } };

        const { result } = await this._makeRequest(sysPrompt, userPrompt, generationConfig);
        return this._parseResponse(result, generationConfig.responseSchema);
    },

    async suggestItems(parentPath, structure, suggestItemPrompt, parentInstruction = '', guidance = '', count = 20, abortPrevious = true) {
        const readablePath = parentPath ? parentPath.replace(/\//g, ' > ').replace(/_/g, ' ') : 'Top-Level';
        const globalPrompt = suggestItemPrompt.replace('{parentPath}', readablePath).replace(/{count}/g, String(count));

        let contextInfo = `For context, here are the existing sibling items at the same level:\n${JSON.stringify(structure, null, 2)}`;
        if (parentInstruction) {
            contextInfo = `Parent Category: "${readablePath}"\nInstructions: "${parentInstruction}"\n\n${contextInfo}`;
        }

        let userPrompt = `${contextInfo}\n\nPlease provide new suggestions for the '${readablePath}' category.`;

        if (guidance) {
            userPrompt += `\n\nAd-hoc Guidance: "${guidance.trim()}"`;
        }
        const generationConfig = {
            responseMimeType: "application/json",
            responseSchema: {
                type: "ARRAY",
                items: {
                    type: "OBJECT",
                    properties: {
                        name: {
                            type: "STRING",
                            description: "A unique, descriptive name for a new sub-category. MUST use underscores_between_words. MUST NOT be a generic placeholder. MUST NOT contain the parent category's name."
                        },
                        instruction: {
                            type: "STRING",
                            description: "A brief, helpful description of the item's purpose."
                        }
                    },
                    required: ["name", "instruction"]
                }
            }
        };

        const { result, request } = await this._makeRequest(globalPrompt, userPrompt, generationConfig, abortPrevious);
        return { suggestions: this._parseResponse(result, generationConfig.responseSchema), request };
    },

    /**
     * Generate prompt templates by combining wildcard category paths.
     * Sends leaf category names for better LLM context, then reconstructs full paths.
     * @param {Object<string, string>} pathMap - Mapping of leaf names to full paths
     * @param {string} instructions - Custom instructions for template style
     * @param {string} templatePrompt - The system prompt for template generation
     * @returns {Promise<string[]>} Array of generated template strings with full paths
     */
    async generateTemplates(pathMap, instructions, templatePrompt, guidance = '', count = 20) {
        // Build list of leaf names for LLM (semantic context without full path clutter)
        const leafNames = Object.keys(pathMap);
        const leafList = leafNames.map(name => `~~${name}~~`).join(', ');

        // Create multipart prompt structure for caching
        // Part 1: System Prompt (Template instructions) - Cached
        // Part 2: Large Category List - Cached
        // Part 3: User instructions - Not cached (handled in _makeRequest logic by appending userPrompt)

        // We pass the "System" parts as the globalPrompt
        const globalPromptParts = [
            { text: templatePrompt.replace(/{count}/g, String(count)), cache: true }, // Cache the base instruction
            { text: `AVAILABLE WILDCARD CATEGORIES:\n${leafList}`, cache: true } // Cache the heavy list
        ];

        // The userPrompt will be appended as the final non-cached part
        let userPrompt = `INSTRUCTIONS: ${instructions}`;
        if (guidance) {
            userPrompt += `\n\nAd-hoc Guidance: "${guidance.trim()}"`;
        }

        const generationConfig = {
            responseMimeType: "application/json",
            responseSchema: { type: "ARRAY", items: { type: "STRING" } }
        };

        const { result } = await this._makeRequest(globalPromptParts, userPrompt, generationConfig);
        let templates = this._parseResponse(result, generationConfig.responseSchema);

        // Validation BEFORE expansion (leaf names are used directly)
        const validLeaves = new Set(leafNames);
        const seen = new Set();

        templates = templates.filter(t => {
            t = String(t).trim();
            if (!t || seen.has(t)) return false;
            seen.add(t);

            // Find all ~~LeafName~~ or __LeafName__ placeholders
            const placeholders = t.match(/~~([^~]+)~~|__([^_]+)__/g) || [];

            // Require at least 2 different categories per template
            if (placeholders.length < 2) {
                console.warn(`Template rejected (fewer than 2 placeholders): "${t}"`);
                return false;
            }

            // All leaf names must be in our valid set
            const allValid = placeholders.every(p => {
                // Remove delimiters (~~ or __)
                const leafName = p.replace(/~~|__/g, '');
                const isValid = validLeaves.has(leafName);
                if (!isValid) {
                    console.warn(`Template rejected (invalid placeholder '${leafName}'): "${t}" - Valid leaves:`, Array.from(validLeaves));
                }
                return isValid;
            });
            return allValid;
        });

        // NOW expand valid templates: ~~LeafName~~ -> ~~FullPath~~ (and normalize to ~~)
        return templates.map(t => {
            return t.replace(/(?:~~(.+?)~~|__(.+?)__)/g, (match, p1, p2) => {
                const leafName = p1 || p2;
                const fullPath = pathMap[leafName];
                return fullPath ? `~~${fullPath}~~` : match;
            });
        });
    },

    /**
     * Analyze category paths and assign semantic roles using LLM.
     * Called for categories that heuristics couldn't classify.
     * @param {Array<{nodeId: string, path: string}>} unknownCategories
     * @param {function({processed: number}): void} [onProgress]
     * @returns {Promise<Object<string, {role: string, type: string, confidence: number}>>}
     */
    async analyzeCategories(unknownCategories, onProgress) {
        if (!unknownCategories || unknownCategories.length === 0) return {};

        const results = {};
        const batchSize = 20; // Process in batches to avoid token limits

        // System prompt for category classification
        const roleDefinitions = Object.entries(ROLE_DESCRIPTIONS)
            .map(([role, desc]) => `- ${role}: ${desc}`)
            .join('\n');

        const systemPrompt = `You are a semantic classifier for image generation prompt categories.
Classify each category path into ONE of these roles:
${roleDefinitions}

Return a JSON array with your classifications. Be concise.`;

        const generationConfig = {
            responseMimeType: "application/json",
            responseSchema: {
                type: "ARRAY",
                items: {
                    type: "OBJECT",
                    properties: {
                        nodeId: { type: "STRING", description: "The category node ID" },
                        role: { type: "STRING", description: "One of: Subject, Location, Style, Modifier, Wearable, Object, Action" },
                        type: { type: "STRING", description: "Subtype like Person, Creature, Indoor, Artistic, etc." }
                    },
                    required: ["nodeId", "role"]
                }
            }
        };

        // Pre-calculate lowercased versions for faster role validation inside the loop
        const validRoles = ['Subject', 'Location', 'Style', 'Modifier', 'Wearable', 'Object', 'Action'];
        const validRolesMap = new Map(validRoles.map(r => [r.toLowerCase(), r]));

        // Process in batches
        for (let i = 0; i < unknownCategories.length; i += batchSize) {
            const batch = unknownCategories.slice(i, i + batchSize);

            // Build user prompt with path context
            const categoryList = batch.map(({ nodeId, path }) =>
                `- ID: ${nodeId} | Path: ${path.replace(/\//g, ' > ').replace(/_/g, ' ')}`
            ).join('\n');

            const userPrompt = `Classify these ${batch.length} category paths:\n\n${categoryList}`;

            try {
                const { result } = await this._makeRequest(systemPrompt, userPrompt, generationConfig);
                const parsed = this._parseResponse(result, generationConfig.responseSchema);

                // Validate and store results
                if (Array.isArray(parsed)) {
                    for (const item of parsed) {
                        if (item.nodeId && item.role) {
                            // Validate role is one of the allowed values
                            const itemRoleLower = item.role.toLowerCase();
                            const foundOriginal = validRolesMap.get(itemRoleLower);

                            if (foundOriginal) {
                                results[item.nodeId] = {
                                    role: foundOriginal,
                                    type: item.type || 'General',
                                    confidence: 0.75 // LLM confidence
                                };
                            }
                        }
                    }
                }

                if (onProgress) {
                    onProgress({ processed: Math.min(i + batchSize, unknownCategories.length) });
                }
            } catch (error) {
                console.error('Category analysis batch failed:', error);
                // Continue with next batch
            }
        }

        return results;
    },

    /**
     * Use AI to pick the best category for each duplicate wildcard.
     * Processes duplicates in configurable batches with optional parallelism and cooldown.
     * @param {Array} duplicates - Array of {normalized, locations, count} from findDuplicates
     * @param {{batchSize?: number, parallelRequests?: number, cooldownMs?: number}} options
     * @param {function({processed: number, total: number}): void} [onProgress] - Progress callback
     * @returns {Promise<Map<string, string>>} Map of normalized wildcard → path to keep
     */
    async pickBestCategoryForDuplicates(duplicates, options = {}, onProgress = null) {
        const { batchSize = 10, parallelRequests = 1, cooldownMs = 0 } = options;
        const decisions = new Map();

        if (!duplicates || duplicates.length === 0) return decisions;

        // Split into batches
        const batches = [];
        for (let i = 0; i < duplicates.length; i += batchSize) {
            batches.push(duplicates.slice(i, i + batchSize));
        }

        // Use configurable prompt (allows user customization in future)
        const systemPrompt = Config.DEFAULT_DEDUPLICATE_PROMPT;

        const generationConfig = {
            responseMimeType: "application/json",
            responseSchema: {
                type: "ARRAY",
                items: {
                    type: "OBJECT",
                    properties: {
                        wildcard: { type: "STRING", description: "The normalized duplicate wildcard" },
                        keep_path: { type: "STRING", description: "Full path to the category that should keep this wildcard" }
                    },
                    required: ["wildcard", "keep_path"]
                }
            }
        };

        let processed = 0;

        // Process batches with parallelism
        for (let i = 0; i < batches.length; i += parallelRequests) {
            const parallelBatches = batches.slice(i, i + parallelRequests);

            const batchPromises = parallelBatches.map(async (batch) => {
                // Build user prompt for this batch
                const batchPrompt = batch.map(d => {
                    const uniquePaths = new Set();
                    const pathOptions = [];
                    for (const l of d.locations) {
                        if (!uniquePaths.has(l.path)) {
                            uniquePaths.add(l.path);
                            pathOptions.push(`  - ${l.path.replace(/\//g, ' > ').replace(/_/g, ' ')}`);
                        }
                    }
                    return `Wildcard: "${d.normalized}"\nFound in:\n${pathOptions.join('\n')}`;
                }).join('\n\n');

                const userPrompt = `Please analyze these ${batch.length} duplicate wildcards and pick the best category for each:\n\n${batchPrompt}`;

                try {
                    const { result } = await this._makeRequest(systemPrompt, userPrompt, generationConfig, false);
                    const parsed = this._parseResponse(result, generationConfig.responseSchema);

                    // Store decisions
                    if (Array.isArray(parsed)) {
                        parsed.forEach(item => {
                            if (item.wildcard && item.keep_path) {
                                decisions.set(item.wildcard.toLowerCase().trim(), item.keep_path);
                            }
                        });
                    }

                    processed += batch.length;
                    if (onProgress) {
                        onProgress({ processed, total: duplicates.length });
                    }
                } catch (error) {
                    console.error('AI batch processing failed:', error);
                    // On error, don't add decisions for this batch (will fallback in cleanDuplicates)
                    processed += batch.length;
                    if (onProgress) {
                        onProgress({ processed, total: duplicates.length });
                    }
                }
            });

            await Promise.all(batchPromises);

            // Apply cooldown between batch groups (not after last)
            if (cooldownMs > 0 && i + parallelRequests < batches.length) {
                await new Promise(resolve => setTimeout(resolve, cooldownMs));
            }
        }

        return decisions;
    },

    async testConnection(provider, uiCallback, explicitKey = null) {
        if (uiCallback) uiCallback(`Testing connection to ${provider}...`, 'info');

        try {
            let url, requestOptions = { method: 'GET', headers: {} };

            // Helper to get key: use explicit argument first, then DOM
            const getKey = (id) => explicitKey || document.getElementById(id)?.value?.trim() || '';
            const getVal = (id) => document.getElementById(id)?.value?.trim() || '';

            if (provider === 'gemini') {
                const apiKey = getKey('gemini-api-key');
                if (!apiKey) throw new Error("Gemini API key not provided.");
                url = `https://generativelanguage.googleapis.com/v1beta/models`;
                requestOptions.headers['x-goog-api-key'] = apiKey;
            } else if (provider === 'openrouter') {
                const apiKey = getKey('openrouter-api-key');
                if (!apiKey) throw new Error("OpenRouter API key not provided.");

                // 1. Verify Key first using /auth/key endpoint
                const authUrl = 'https://openrouter.ai/api/v1/auth/key';
                const authOptions = {
                    method: 'GET',
                    headers: { 'Authorization': `Bearer ${apiKey}` }
                };
                const authResult = await this._fetchWithRetry(authUrl, authOptions, null, 3, 0, null);

                if (authResult.status === 401) {
                    throw new Error("Invalid OpenRouter API Key.");
                } else if (!authResult.ok) {
                    // Some other error, but let's try reading text
                    const text = authResult.text || 'Could not retrieve error details.';
                    throw new Error(`OpenRouter Auth Check Failed: ${authResult.status} - ${text}`);
                }

                // 2. Fetch Models
                url = `https://openrouter.ai/api/v1/models`;
                requestOptions.headers['Authorization'] = `Bearer ${apiKey}`;

            } else if (provider === 'groq') {
                const apiKey = getKey('groq-api-key');
                if (!apiKey) throw new Error("Groq API key not provided.");
                url = 'https://api.groq.com/openai/v1/models';
                requestOptions.headers['Authorization'] = `Bearer ${apiKey}`;
            } else if (provider === 'custom') {
                const customUrl = getVal('custom-api-url');
                if (!customUrl) throw new Error("Custom API URL is not provided.");
                url = `${customUrl.replace(/\/$/, '')}/models`;
                const apiKey = getKey('custom-api-key');
                if (apiKey) {
                    requestOptions.headers['Authorization'] = `Bearer ${apiKey}`;
                }
            }

            if (!url) throw new Error("Could not determine URL for testing.");

            const fetchResult = await this._fetchWithRetry(url, requestOptions, null, 3, 0, null);
            if (!fetchResult.ok) {
                const errorText = fetchResult.text || 'Could not retrieve error details.';
                throw new Error(`Request failed: ${fetchResult.status}. Response: ${errorText}`);
            }
            const data = await fetchResult.res.json();

            let successMessage = '';
            let models = [];

            if (provider === 'gemini') {
                if (!data.models) throw new Error('Invalid response from Gemini API.');
                successMessage = `Gemini connection successful! Found ${data.models.length} models.`;
                models = data.models;
            } else if (provider === 'openrouter') {
                const list = Array.isArray(data) ? data : (data.data || []);
                if (!list.length && !Array.isArray(list)) throw new Error('Invalid response from OpenRouter API.');

                successMessage = `OpenRouter key verified! Found ${list.length} models.`;
                models = list;
            } else if (provider === 'groq') {
                const list = Array.isArray(data) ? data : (data.data || []);
                successMessage = `Groq connection successful! Found ${list.length} models.`;
                models = list;
            } else if (provider === 'custom') {
                const list = Array.isArray(data) ? data : (data.data || []);
                successMessage = `Custom API connection successful! Found ${list.length} models.`;
                models = list;
            }

            if (uiCallback) uiCallback(successMessage, 'success');
            return models; // Return models so UI can populate lists

        } catch (error) {
            console.error("Connection Test Error:", error);
            let message = `Connection failed: ${error.message}`;
            if (error instanceof TypeError && error.message === 'Failed to fetch') {
                message += '\n\nThis is likely a Cross-Origin Resource Sharing (CORS) issue.';
            }
            if (uiCallback) uiCallback(message, 'error'); // Use 'error' type for notification
            throw error;
        }
    },

    _prepareRequest(globalPrompt, userPrompt, generationConfig = {}) {
        const endpoint = document.getElementById('api-endpoint').value; // Still reading DOM for active endpoint
        let apiKey, url, payload, headers = { 'Content-Type': 'application/json' };

        const getKey = (id) => document.getElementById(id)?.value?.trim() || '';
        const getVal = (id) => document.getElementById(id)?.value?.trim() || '';

        // Common Parameters from Config - only use if not default
        const temp = Config.MODEL_TEMPERATURE;
        const maxTokens = Config.MODEL_MAX_TOKENS;
        const topP = Config.MODEL_TOP_P;
        const topK = Config.MODEL_TOP_K ?? 0;

        if (endpoint === 'gemini') {
            apiKey = getKey('gemini-api-key');
            const model = getVal('gemini-model-name') || 'gemini-1.5-flash';
            if (!apiKey) throw new Error("Gemini API key is not provided.");
            url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
            headers['x-goog-api-key'] = apiKey;

            const geminiGenConfig = {
                ...generationConfig // Allow overrides
            };
            // Only include parameters if they differ from defaults
            if (temp !== undefined && temp !== 0.7) geminiGenConfig.temperature = temp;
            if (maxTokens && maxTokens !== 1000) geminiGenConfig.maxOutputTokens = maxTokens;
            if (topP !== undefined && topP !== 1.0) geminiGenConfig.topP = topP;
            if (topK > 0) geminiGenConfig.topK = topK;

            payload = {
                contents: [
                    { role: "user", parts: [{ text: globalPrompt }] },
                    { role: "model", parts: [{ text: "Understood." }] },
                    { role: "user", parts: [{ text: userPrompt }] }
                ],
                generationConfig: geminiGenConfig
            };
        } else if (endpoint === 'openrouter' || endpoint === 'groq' || endpoint === 'custom') {
            const isCustom = endpoint === 'custom';
            const isGroq = endpoint === 'groq';

            if (isCustom) {
                apiKey = getKey('custom-api-key');
            } else if (isGroq) {
                apiKey = getKey('groq-api-key');
            } else {
                apiKey = getKey('openrouter-api-key');
            }

            const model = getVal(isCustom ? 'custom-model-name' : (isGroq ? 'groq-model-name' : 'openrouter-model-name'))
                || (isCustom ? "" : (isGroq ? "llama3-70b-8192" : ":free"));

            if (!isCustom && !apiKey) throw new Error(`${isGroq ? 'Groq' : 'OpenRouter'} API key is not provided.`);

            if (isCustom) {
                const customUrl = getVal('custom-api-url');
                if (!customUrl) throw new Error("Custom API URL is not provided.");
                url = `${customUrl.replace(/\/$/, '')}/chat/completions`;
            } else if (isGroq) {
                url = 'https://api.groq.com/openai/v1/chat/completions';
            } else {
                url = `https://openrouter.ai/api/v1/chat/completions`;
            }

            if (apiKey) headers['Authorization'] = `Bearer ${apiKey}`;

            // Handle multipart content for caching vs simple string
            let messages;
            if (Config.ENABLE_PROMPT_CACHING && Config.API_ENDPOINT === 'openrouter') {
                const content = this._constructMultipartContent(globalPrompt, userPrompt, model);
                messages = [{ role: "user", content }];
            } else {
                // Fallback / Standard handling (OpenAI/Grok don't need explicit multipart for simple caching usually, but consistent structure helps)
                // However, for compatibility with non-vision/non-advanced endpoints, we keep simple string if not caching explicitly
                // Actually, let's stick to simple string concatenation if caching is disabled or not OpenRouter to reduce risk
                messages = [
                    {
                        role: "user", content: Array.isArray(globalPrompt)
                            ? globalPrompt.map(p => p.text).join('\n\n') + '\n\n' + userPrompt
                            : `${globalPrompt}\n\n${userPrompt}`
                    }
                ];
            }

            payload = {
                model,
                messages
            };

            // Only include parameters if they differ from defaults
            if (temp !== undefined && temp !== 0.7) payload.temperature = temp;
            if (maxTokens && maxTokens !== 1000) payload.max_tokens = maxTokens;
            if (topP !== undefined && topP !== 1.0) payload.top_p = topP;

            // Add extended parameters if not default
            if (topK > 0) payload.top_k = topK;
            if (Config.MODEL_FREQUENCY_PENALTY !== 0) payload.frequency_penalty = Config.MODEL_FREQUENCY_PENALTY;
            if (Config.MODEL_PRESENCE_PENALTY !== 0) payload.presence_penalty = Config.MODEL_PRESENCE_PENALTY;
            if (Config.MODEL_REPETITION_PENALTY !== 1) payload.repetition_penalty = Config.MODEL_REPETITION_PENALTY;
            if (Config.MODEL_MIN_P > 0) payload.min_p = Config.MODEL_MIN_P;
            if (Config.MODEL_TOP_A > 0) payload.top_a = Config.MODEL_TOP_A;
            if (Config.MODEL_SEED > 0) payload.seed = Config.MODEL_SEED;



            // Reasoning Parameters
            const reasoning = {};
            if (Config.MODEL_REASONING_EFFORT && Config.MODEL_REASONING_EFFORT !== 'default') {
                reasoning.effort = Config.MODEL_REASONING_EFFORT;
            }
            if (Config.MODEL_REASONING_MAX_TOKENS > 0) {
                reasoning.max_tokens = Config.MODEL_REASONING_MAX_TOKENS;
            }
            // Only add reasoning object if it has properties
            if (Object.keys(reasoning).length > 0) {
                payload.reasoning = reasoning;
            }

            if (isCustom) {
                const schema = this._constructJsonSchema(generationConfig);
                payload.response_format = { type: "json_schema", json_schema: schema };
            } else {
                payload.response_format = { type: "json_object" };
            }
        } else {
            throw new Error("Invalid API endpoint.");
        }
        return { url, payload, headers };
    },

    /**
     * Helper to construct multipart content for OpenRouter caching
     * @param {string|Array} globalPrompt 
     * @param {string} userPrompt 
     * @param {string} model 
     * @returns {Array} content array for messages
     */
    _constructMultipartContent(globalPrompt, userPrompt, model) {
        // Only apply caching if enabled and using OpenRouter
        const useCaching = Config.ENABLE_PROMPT_CACHING && Config.API_ENDPOINT === 'openrouter';
        const isAnthropic = model.includes('claude');
        const content = [];

        // Handle globalPrompt (can be string or array of parts)
        if (Array.isArray(globalPrompt)) {
            globalPrompt.forEach((part, index) => {
                const item = { type: "text", text: part.text };
                // Apply cache control if requested and enabled
                // For Anthropic, we can have up to 4 breakpoints.
                // We typically cache the system prompt/large context.
                if (useCaching && part.cache) {
                    item.cache_control = { type: "ephemeral" };
                    // For Anthropic models, explicit TTL is supported to extend cache lifetime
                    if (isAnthropic && Config.CACHE_TTL) {
                        item.cache_control.ttl = Config.CACHE_TTL;
                    }
                }
                content.push(item);
            });
        } else {
            // Standard string system prompt
            const item = { type: "text", text: globalPrompt };
            if (useCaching) {
                item.cache_control = { type: "ephemeral" };
            }
            content.push(item);
        }

        // Add user prompt (never cached usually, as it changes)
        content.push({ type: "text", text: userPrompt });

        return content;
    },

    _extractPartialJson(str) {
        const fixedStr = str.trim();
        if (!fixedStr) return null;

        let closeChars = '';
        let inString = false;
        let escape = false;

        for (let i = 0; i < fixedStr.length; i++) {
            const c = fixedStr[i];
            if (inString) {
                if (escape) escape = false;
                else if (c === '\\') escape = true;
                else if (c === '"') inString = false;
            } else {
                if (c === '"') inString = true;
                else if (c === '{') closeChars = '}' + closeChars;
                else if (c === '[') closeChars = ']' + closeChars;
                else if (c === '}') closeChars = closeChars.replace(/^}/, '');
                else if (c === ']') closeChars = closeChars.replace(/^]/, '');
            }
        }

        let attemptStr = fixedStr;
        if (inString) attemptStr += '"';

        // Remove trailing commas before appending close brackets
        attemptStr = attemptStr.replace(/,\s*$/, '');
        attemptStr += closeChars;

        // Remove internal trailing commas right before closing brackets/braces
        // Done by removing a comma and any whitespace before a bracket/brace
        // ONLY if it's not inside a string literal.
        // It's safer to just do a quick loop from the end instead of regex.
        // Let's use a regex that avoids modifying string contents by looking for
        // trailing commas right before the closing characters we just appended.
        // Actually, replacing inner trailing commas safely requires a mini-parser.
        // For partial recovery, a simpler regex that replaces `, ]` and `, }` is risky.
        // The safest fallback is parsing and ignoring the internal commas or removing only commas that are part of the structure.

        let cleanedStr = '';
        let insideString = false;
        let isEscaped = false;

        for (let i = 0; i < attemptStr.length; i++) {
            const char = attemptStr[i];

            if (insideString) {
                if (isEscaped) {
                    isEscaped = false;
                } else if (char === '\\') {
                    isEscaped = true;
                } else if (char === '"') {
                    insideString = false;
                }
                cleanedStr += char;
            } else {
                if (char === '"') {
                    insideString = true;
                    cleanedStr += char;
                } else if (char === ',' && i < attemptStr.length - 1) {
                    // Check next non-whitespace char
                    let nextCharIdx = i + 1;
                    while (nextCharIdx < attemptStr.length && /\s/.test(attemptStr[nextCharIdx])) {
                        nextCharIdx++;
                    }
                    if (nextCharIdx < attemptStr.length && (attemptStr[nextCharIdx] === ']' || attemptStr[nextCharIdx] === '}')) {
                        // Skip the comma
                    } else {
                        cleanedStr += char;
                    }
                } else {
                    cleanedStr += char;
                }
            }
        }

        try {
            return JSON.parse(cleanedStr);
        } catch (e) {
            return null;
        }
    },

    _parseResponse(result, schema) {
        const endpoint = document.getElementById('api-endpoint').value;
        let contentStr = '';
        let content = null;

        try {
            if (endpoint === 'gemini') {
                contentStr = result?.candidates?.[0]?.content?.parts?.[0]?.text || '';
            } else if (endpoint === 'openrouter' || endpoint === 'custom' || endpoint === 'groq') {
                contentStr = result?.choices?.[0]?.message?.content?.trim() || '';
                const match = /```(?:json)?\s*([\s\S]*?)\s*```/.exec(contentStr);
                if (match) contentStr = match[1];
            }

            if (!contentStr) {
                throw new Error("Empty response content");
            }

            try {
                content = JSON.parse(contentStr);
            } catch (jsonErr) {
                // If parsing fails, try graceful extraction of partial data
                content = this._extractPartialJson(contentStr);
                if (!content) {
                    throw jsonErr; // Re-throw original error if partial extraction fails
                }
                console.warn("Successfully extracted partial JSON data from a malformed response.");
            }

            if (content && schema) {
                const { isValid, errors } = validate(content, schema);
                if (!isValid) {
                    console.error("Schema validation failed:", errors);
                    throw new Error(`The AI returned data in an unexpected format. Details: ${errors.join(', ')}`);
                }
            }

            if (Array.isArray(content)) return content;
            if (typeof content === 'object' && content !== null) {
                return content.wildcards || content.categories || content.items || content;
            }
            return [];
        } catch (e) {
            console.error("Failed to parse AI response:", {
                endpoint,
                error: e.message,
                stack: e.stack,
                contentStr,
                fullResult: result
            });
            throw new Error(`The AI returned a malformed response. Error: ${e.message}`);
        }
    },

    /**
     * Test the currently selected model with a realistic wildcard generation request.
     * Returns stats including response time, JSON support, and raw response for debugging.
     */
    async testModel(provider, apiKey, modelName, uiCallback) {
        const startTime = performance.now();

        // Load real data from initial-data.yaml to make the test realistic
        let testCategoryPath = 'CREATURES_and_BEINGS/Mythical_Fantasy';
        let testExistingItems = ['dragon', 'griffin', 'unicorn', 'fairy', 'goblin', 'troll'];
        let testInstruction = 'Legendary and fantasy creatures';

        try {
            const yamlResponse = await fetch('data/initial-data.yaml');
            if (yamlResponse.ok) {
                const yamlText = await yamlResponse.text();
                const YAML = await import('https://cdn.jsdelivr.net/npm/yaml@2.3.4/browser/index.js');
                const data = YAML.parse(yamlText);

                // Try to get real data from CREATURES_and_BEINGS > Mythical_Fantasy
                if (data?.CREATURES_and_BEINGS?.Mythical_Fantasy) {
                    testCategoryPath = 'CREATURES_and_BEINGS/Mythical_Fantasy';
                    testExistingItems = data.CREATURES_and_BEINGS.Mythical_Fantasy || [];
                    testInstruction = 'Legendary and fantasy creatures';
                }
            }
        } catch (e) {
            console.warn('Failed to load initial-data.yaml for test, using fallback data', e);
        }

        // Use the actual system prompt from the app's config
        const readablePath = testCategoryPath.replace(/\//g, ' > ').replace(/_/g, ' ');
        const systemPrompt = Config.DEFAULT_SYSTEM_PROMPT.replace('{category}', readablePath).replace(/{count}/g, '20');
        const userPrompt = `Category Path: '${readablePath}'\nExisting Wildcards: ${testExistingItems.slice(0, 20).join(', ')}\nCustom Instructions: "${testInstruction}"`;

        try {
            let url, headers, payload;

            // Only include parameters if they differ from defaults
            const temp = Config.MODEL_TEMPERATURE;
            const maxTokens = Config.MODEL_MAX_TOKENS;
            const topP = Config.MODEL_TOP_P;
            const topK = Config.MODEL_TOP_K ?? 0;

            if (provider === 'gemini') {
                url = `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent`;
                headers = {
                    'Content-Type': 'application/json',
                    'x-goog-api-key': apiKey
                };

                const geminiGenConfig = {
                    responseMimeType: 'application/json',
                    responseSchema: { type: 'ARRAY', items: { type: 'STRING' } }
                };
                // Only include if different from defaults
                if (temp !== undefined && temp !== 0.7) geminiGenConfig.temperature = temp;
                if (maxTokens && maxTokens !== 1000) geminiGenConfig.maxOutputTokens = maxTokens;
                if (topP !== undefined && topP !== 1.0) geminiGenConfig.topP = topP;
                if (topK > 0) geminiGenConfig.topK = topK;

                payload = {
                    contents: [
                        { role: "user", parts: [{ text: systemPrompt }] },
                        { role: "model", parts: [{ text: "Understood." }] },
                        { role: "user", parts: [{ text: userPrompt }] }
                    ],
                    generationConfig: geminiGenConfig
                };
            } else if (provider === 'openrouter' || provider === 'custom') {
                const isCustom = provider === 'custom';

                if (isCustom) {
                    const baseUrl = document.getElementById('custom-api-url')?.value || Config?.API_URL_CUSTOM || '';
                    url = baseUrl.replace(/\/$/, '') + '/chat/completions';
                } else {
                    url = 'https://openrouter.ai/api/v1/chat/completions';
                }

                headers = {
                    'Content-Type': 'application/json',
                    ...(apiKey && { 'Authorization': `Bearer ${apiKey}` }),
                    ...(provider === 'openrouter' && { 'HTTP-Referer': window.location.origin })
                };

                payload = {
                    model: modelName,
                    messages: [
                        { role: 'user', content: `${systemPrompt}\n\n${userPrompt}` }
                    ],
                    response_format: { type: 'json_object' }
                };

                // Only include if different from defaults
                if (temp !== undefined && temp !== 0.7) payload.temperature = temp;
                if (maxTokens && maxTokens !== 1000) payload.max_tokens = maxTokens;
                if (topP !== undefined && topP !== 1.0) payload.top_p = topP;

                // Add extended parameters if not default
                if (topK > 0) payload.top_k = topK;
                if (Config.MODEL_FREQUENCY_PENALTY !== 0) payload.frequency_penalty = Config.MODEL_FREQUENCY_PENALTY;
                if (Config.MODEL_PRESENCE_PENALTY !== 0) payload.presence_penalty = Config.MODEL_PRESENCE_PENALTY;
                if (Config.MODEL_REPETITION_PENALTY !== 1) payload.repetition_penalty = Config.MODEL_REPETITION_PENALTY;
                if (Config.MODEL_MIN_P > 0) payload.min_p = Config.MODEL_MIN_P;
                if (Config.MODEL_TOP_A > 0) payload.top_a = Config.MODEL_TOP_A;
                if (Config.MODEL_SEED > 0) payload.seed = Config.MODEL_SEED;

                // Reasoning Parameters
                const reasoning = {};
                if (Config.MODEL_REASONING_EFFORT && Config.MODEL_REASONING_EFFORT !== 'default') {
                    reasoning.effort = Config.MODEL_REASONING_EFFORT;
                }
                if (Config.MODEL_REASONING_MAX_TOKENS > 0) {
                    reasoning.max_tokens = Config.MODEL_REASONING_MAX_TOKENS;
                }
                if (Object.keys(reasoning).length > 0) {
                    payload.reasoning = reasoning;
                }
            }

            // Fallback logic for models that don't support json_object
            const makeRequest = async (currentPayload) => {
                const options = { method: 'POST', headers, body: JSON.stringify(currentPayload) };
                const fetchResult = await this._fetchWithRetry(url, options, currentPayload, 3, 0, null);
                if (!fetchResult.ok) {
                    return fetchResult;
                }
                return { ok: true, json: await fetchResult.res.json() };
            };

            let reqResult = await makeRequest(payload);
            const duration = Math.round(performance.now() - startTime);

            // Retry if 400 error regarding JSON mode (OpenAI generic) or LMStudio specific strictness
            if (!reqResult.ok && reqResult.status === 400 &&
                payload.response_format) {

                const errText = reqResult.text;
                // LMStudio specific error: "must be 'json_schema' or 'text'"
                if (errText.includes("must be 'json_schema' or 'text'")) {
                    console.warn("LMStudio strict JSON mode detected, retrying with json_schema...");

                    // Convert standard config to JSON Schema
                    // For testModel, we fundamentally want an array of strings
                    const schema = this._constructJsonSchema({
                        responseSchema: { type: "ARRAY", items: { type: "STRING" } }
                    });

                    payload.response_format = {
                        type: "json_schema",
                        json_schema: schema
                    };
                    reqResult = await makeRequest(payload);

                } else if (errText.includes('JSON mode') || errText.includes('not supported') || errText.includes('INVALID_ARGUMENT')) {
                    // Fallback for others: just remove response_format
                    console.warn("JSON mode failed, retrying without response_format...");
                    delete payload.response_format;
                    reqResult = await makeRequest(payload);
                }
            }

            if (!reqResult.ok) {
                let params = `HTTP ${reqResult.status}`;
                try {
                    const errJson = JSON.parse(reqResult.text);
                    if (errJson.error && errJson.error.message) {
                        params += `: ${errJson.error.message}`;
                        if (errJson.error.metadata && errJson.error.metadata.raw) {
                            params += `\nDetails: ${errJson.error.metadata.raw}`;
                        }
                    } else if (errJson.message) {
                        params += `: ${errJson.message}`;
                    } else {
                        params += `: ${reqResult.text}`;
                    }
                } catch (e) {
                    params += `: ${reqResult.text}`;
                }
                throw new Error(params);
            }

            const result = reqResult.json;

            // Extract the response content
            const message = result.choices?.[0]?.message;
            let rawContent = message?.content || result.candidates?.[0]?.content?.parts?.[0]?.text || '';

            // Check for reasoning content (OpenRouter/thinking models)
            if (message?.reasoning) {
                rawContent = `[Reasoning]\n${message.reasoning}\n\n[Content]\n${rawContent}`;
            } else if (message?.reasoning_content) {
                rawContent = `[Reasoning]\n${message.reasoning_content}\n\n[Content]\n${rawContent}`;
            }

            // Check if it's valid JSON array or object
            let parsedContent = null;
            let supportsJson = false;
            try {
                let contentToParse = rawContent;
                // If we combined reasoning and content, we only want to parse the actual content part for JSON
                if (contentToParse.includes('[Content]\n')) {
                    contentToParse = contentToParse.split('[Content]\n')[1] || '';
                }
                contentToParse = contentToParse.trim();

                // Handle markdown code blocks
                const match = /```(?:json)?\s*([\s\S]*?)\s*```/.exec(contentToParse);
                if (match) {
                    contentToParse = match[1];
                }

                parsedContent = JSON.parse(contentToParse);

                if (Array.isArray(parsedContent)) {
                    supportsJson = parsedContent.length > 0;
                } else if (typeof parsedContent === 'object' && parsedContent !== null) {
                    // Check for common wrapper keys or if it's just a valid object (which implies JSON support)
                    // If we used json_schema with a wrapper key (like "items"), we need to extract it
                    if (parsedContent.items && Array.isArray(parsedContent.items)) {
                        parsedContent = parsedContent.items; // Unwrap for count/display
                        supportsJson = true;
                    } else {
                        supportsJson = true;
                        // Try to find array for count
                        const values = Object.values(parsedContent);
                        const foundArray = values.find(v => Array.isArray(v));
                        if (foundArray) {
                            parsedContent = foundArray; // Use this for count
                        }
                    }
                }
            } catch (e) {
                // Fallback: loose check
                supportsJson = rawContent.includes('[') && rawContent.includes(']');
            }

            const stats = {
                responseTime: duration,
                modelName: modelName,
                supportsJson: supportsJson,
                provider: provider,
                rawResponse: rawContent,
                parsedContent: parsedContent, // Pass the full parsed object
                parsedCount: Array.isArray(parsedContent) ? parsedContent.length : 0,
                usage: result.usage || null,
                request: { url, headers, payload } // Return request details
            };

            if (uiCallback) {
                uiCallback({ success: true, stats });
            }

            return stats;
        } catch (error) {
            const duration = Math.round(performance.now() - startTime);
            if (uiCallback) {
                uiCallback({ success: false, error: error.message, responseTime: duration });
            }
            throw error;
        }
    },

    /**
     * Helper to construct a JSON schema object compatible with OpenAI/LMStudio
     * from our internal generationConfig format.
     */
    _constructJsonSchema(generationConfig) {
        // Default schema if none provided: wrapper object with 'items' array of strings
        const defaultSchema = {
            type: "object",
            properties: {
                items: {
                    type: "array",
                    items: { type: "string" }
                }
            },
            required: ["items"]
        };

        if (!generationConfig || !generationConfig.responseSchema) {
            return {
                name: "wildcard_response",
                strict: true,
                schema: defaultSchema
            };
        }

        const internalSchema = generationConfig.responseSchema;
        let finalSchema = {};

        // Convert Google-style schema to OpenAI JSON Schema
        // Case 1: Array of Strings (most common for us)
        if (internalSchema.type === 'ARRAY' && internalSchema.items && internalSchema.items.type === 'STRING') {
            finalSchema = defaultSchema;
        }
        // Case 2: Array of Objects (used for suggestions)
        else if (internalSchema.type === 'ARRAY' && internalSchema.items && internalSchema.items.type === 'OBJECT') {
            // Need to wrap array in an object for JSON Schema root
            const itemProps = {};
            const requiredProps = [];

            if (internalSchema.items.properties) {
                for (const [key, prop] of Object.entries(internalSchema.items.properties)) {
                    itemProps[key] = {
                        type: prop.type.toLowerCase(),
                        description: prop.description
                    };
                }
            }
            if (internalSchema.items.required) {
                requiredProps.push(...internalSchema.items.required);
            }

            finalSchema = {
                type: "object",
                properties: {
                    items: {
                        type: "array",
                        items: {
                            type: "object",
                            properties: itemProps,
                            required: requiredProps,
                            additionalProperties: false
                        }
                    }
                },
                required: ["items"],
                additionalProperties: false
            };
        }
        else {
            // Fallback to default
            finalSchema = defaultSchema;
        }

        return {
            name: "wildcard_response",
            strict: true, // LMStudio requires strict: true (as string "true" or boolean? Docs say "true", OpenAI says boolean true. Let's try boolean.)
            schema: finalSchema
        };
    },

    // ========== BENCHMARK TEST METHODS ==========

    /**
     * Test the Suggestions feature (suggestItems).
     * Uses real data and the configured suggestion prompt.
     */
    async testSuggestions(provider, apiKey, modelName) {
        const startTime = performance.now();

        // Use the configured suggestion prompt
        const basePrompt = Config.DEFAULT_SUGGEST_ITEM_PROMPT;
        const parentPath = 'CREATURES_and_BEINGS';
        const globalPrompt = basePrompt.replace('{parentPath}', parentPath).replace(/{count}/g, '20');

        // Mock sibling structure for context
        const siblingStructure = {
            'Mythical_Fantasy': { instruction: 'Dragons, unicorns, and fantasy creatures' },
            'Animals': { instruction: 'Real-world animals' }
        };

        const userPrompt = `For context, here are the existing sibling items at the same level:\n${JSON.stringify(siblingStructure, null, 2)}\n\nPlease provide new suggestions for the '${parentPath}' category.`;

        const generationConfig = {
            responseMimeType: "application/json",
            responseSchema: {
                type: "ARRAY",
                items: {
                    type: "OBJECT",
                    properties: {
                        name: { type: "STRING" },
                        instruction: { type: "STRING" }
                    },
                    required: ["name", "instruction"]
                }
            }
        };

        try {
            const { result, request } = await this._makeTestRequest(provider, apiKey, modelName, globalPrompt, userPrompt, generationConfig);
            const duration = Math.round(performance.now() - startTime);

            const parsed = this._parseTestResponse(provider, result, generationConfig.responseSchema);
            const isValidArray = Array.isArray(parsed) && parsed.length > 0;
            const hasCorrectShape = isValidArray && parsed[0]?.name && parsed[0]?.instruction;

            return {
                success: true,
                stats: {
                    responseTime: duration,
                    supportsJson: isValidArray,
                    validSchema: !!hasCorrectShape,
                    parsedCount: isValidArray ? parsed.length : 0,
                    parsedContent: parsed,
                    rawResponse: this._extractRawContent(result, provider),
                    request
                }
            };
        } catch (error) {
            return {
                success: false,
                error: error.message,
                stats: { responseTime: Math.round(performance.now() - startTime) }
            };
        }
    },

    /**
     * Test the Template generation feature.
     * Uses real data and the configured template prompt.
     */
    async testTemplates(provider, apiKey, modelName) {
        const startTime = performance.now();

        const templatePrompt = Config.DEFAULT_TEMPLATE_PROMPT.replace(/{count}/g, '20');

        // Mock path map like the real feature uses
        const pathMap = {
            'A': 'CREATURES_and_BEINGS/Mythical_Fantasy',
            'B': 'ACTIONS/Movement',
            'C': 'PLACES/Natural_Environments'
        };

        let pathContext = '';
        let isFirst = true;
        for (const code in pathMap) {
            if (Object.hasOwn(pathMap, code)) {
                if (!isFirst) pathContext += '\n';
                pathContext += `${code} = "${pathMap[code].replace(/\//g, ' > ').replace(/_/g, ' ')}"`;
                isFirst = false;
            }
        }

        const userPrompt = `PATH MAP:\n${pathContext}\n\nINSTRUCTIONS: Create creative scene compositions`;

        const generationConfig = {
            responseMimeType: "application/json",
            responseSchema: { type: "ARRAY", items: { type: "STRING" } }
        };

        try {
            const { result, request } = await this._makeTestRequest(provider, apiKey, modelName, templatePrompt, userPrompt, generationConfig);
            const duration = Math.round(performance.now() - startTime);

            const parsed = this._parseTestResponse(provider, result, generationConfig.responseSchema);
            const isValidArray = Array.isArray(parsed) && parsed.length > 0;
            // Check if templates contain __X__ or ~~X~~ format codes
            const hasValidTemplates = isValidArray && parsed.some(t => /__[A-Z]+__|~~[A-Z]+~~/.test(String(t)));

            return {
                success: true,
                stats: {
                    responseTime: duration,
                    supportsJson: isValidArray,
                    validSchema: !!hasValidTemplates,
                    parsedCount: isValidArray ? parsed.length : 0,
                    parsedContent: parsed,
                    rawResponse: this._extractRawContent(result, provider),
                    request
                }
            };
        } catch (error) {
            return {
                success: false,
                error: error.message,
                stats: { responseTime: Math.round(performance.now() - startTime) }
            };
        }
    },

    /**
     * Test the Duplicate Finder AI feature.
     * Uses mock duplicate data and the configured deduplicate prompt.
     */
    async testDupeFinder(provider, apiKey, modelName) {
        const startTime = performance.now();

        const systemPrompt = Config.DEFAULT_DEDUPLICATE_PROMPT;

        // Mock duplicate data
        const mockDuplicates = [
            {
                normalized: 'dragon',
                locations: [
                    { path: 'CREATURES_and_BEINGS/Mythical_Fantasy' },
                    { path: 'CREATURES_and_BEINGS/Animals/Reptiles' }
                ]
            },
            {
                normalized: 'sunset',
                locations: [
                    { path: 'LIGHTING/Natural' },
                    { path: 'PLACES/Natural_Environments' }
                ]
            }
        ];

        const batchPrompt = mockDuplicates.map(d => {
            const uniquePaths = new Set();
            const pathOptions = [];
            for (const l of d.locations) {
                if (!uniquePaths.has(l.path)) {
                    uniquePaths.add(l.path);
                    pathOptions.push(`  - ${l.path.replace(/\//g, ' > ').replace(/_/g, ' ')}`);
                }
            }
            return `Wildcard: "${d.normalized}"\nFound in:\n${pathOptions.join('\n')}`;
        }).join('\n\n');

        const userPrompt = `Please analyze these ${mockDuplicates.length} duplicate wildcards and pick the best category for each:\n\n${batchPrompt}`;

        const generationConfig = {
            responseMimeType: "application/json",
            responseSchema: {
                type: "ARRAY",
                items: {
                    type: "OBJECT",
                    properties: {
                        wildcard: { type: "STRING" },
                        keep_path: { type: "STRING" }
                    },
                    required: ["wildcard", "keep_path"]
                }
            }
        };

        try {
            const { result, request } = await this._makeTestRequest(provider, apiKey, modelName, systemPrompt, userPrompt, generationConfig);
            const duration = Math.round(performance.now() - startTime);

            const parsed = this._parseTestResponse(provider, result, generationConfig.responseSchema);
            const isValidArray = Array.isArray(parsed) && parsed.length > 0;
            const hasCorrectShape = isValidArray && parsed[0]?.wildcard && parsed[0]?.keep_path;

            return {
                success: true,
                stats: {
                    responseTime: duration,
                    supportsJson: isValidArray,
                    validSchema: !!hasCorrectShape,
                    parsedCount: isValidArray ? parsed.length : 0,
                    parsedContent: parsed,
                    rawResponse: this._extractRawContent(result, provider),
                    request
                }
            };
        } catch (error) {
            return {
                success: false,
                error: error.message,
                stats: { responseTime: Math.round(performance.now() - startTime) }
            };
        }
    },

    /**
     * Run a comprehensive benchmark testing all 4 AI features.
     * @param {string} provider - API provider (gemini, openrouter, custom)
     * @param {string} apiKey - API key
     * @param {string} modelName - Model name
     * @param {function} onProgress - Callback for progress updates
     * @returns {Promise<Object>} Aggregated benchmark results
     */
    async runBenchmark(provider, apiKey, modelName, onProgress = () => { }) {
        const results = {
            generate: null,
            suggestions: null,
            templates: null,
            dupeFinder: null,
            totalTime: 0,
            passCount: 0,
            failCount: 0
        };

        const startTotal = performance.now();

        // Test 1: Generate Wildcards (existing testModel)
        onProgress({ phase: 'generate', status: 'running' });
        try {
            results.generate = await new Promise((resolve) => {
                this.testModel(provider, apiKey, modelName, resolve);
            });
            results.generate.success = results.generate.success !== false;
        } catch (e) {
            results.generate = { success: false, error: e.message };
        }
        onProgress({ phase: 'generate', status: 'complete', result: results.generate });

        // Test 2: Suggestions
        onProgress({ phase: 'suggestions', status: 'running' });
        results.suggestions = await this.testSuggestions(provider, apiKey, modelName);
        onProgress({ phase: 'suggestions', status: 'complete', result: results.suggestions });

        // Test 3: Templates
        onProgress({ phase: 'templates', status: 'running' });
        results.templates = await this.testTemplates(provider, apiKey, modelName);
        onProgress({ phase: 'templates', status: 'complete', result: results.templates });

        // Test 4: Dupe Finder
        onProgress({ phase: 'dupeFinder', status: 'running' });
        results.dupeFinder = await this.testDupeFinder(provider, apiKey, modelName);
        onProgress({ phase: 'dupeFinder', status: 'complete', result: results.dupeFinder });

        // Calculate totals
        results.totalTime = Math.round(performance.now() - startTotal);
        results.passCount = [results.generate, results.suggestions, results.templates, results.dupeFinder]
            .filter(r => r?.success).length;
        results.failCount = 4 - results.passCount;

        return results;
    },

    /**
     * Helper to make a test request with proper provider handling.
     * Similar to _prepareRequest but for testing with explicit credentials.
     */
    async _makeTestRequest(provider, apiKey, modelName, systemPrompt, userPrompt, generationConfig) {
        let url, headers, payload;

        const temp = Config.MODEL_TEMPERATURE;
        const maxTokens = Config.MODEL_MAX_TOKENS;
        const topP = Config.MODEL_TOP_P;

        if (provider === 'gemini') {
            url = `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent`;
            headers = {
                'Content-Type': 'application/json',
                'x-goog-api-key': apiKey
            };

            const geminiGenConfig = { ...generationConfig };
            if (temp !== undefined && temp !== 0.7) geminiGenConfig.temperature = temp;
            if (maxTokens && maxTokens !== 1000) geminiGenConfig.maxOutputTokens = maxTokens;
            if (topP !== undefined && topP !== 1.0) geminiGenConfig.topP = topP;

            payload = {
                contents: [
                    { role: "user", parts: [{ text: systemPrompt }] },
                    { role: "model", parts: [{ text: "Understood." }] },
                    { role: "user", parts: [{ text: userPrompt }] }
                ],
                generationConfig: geminiGenConfig
            };
        } else {
            const isCustom = provider === 'custom';
            if (isCustom) {
                const baseUrl = document.getElementById('custom-api-url')?.value || Config?.API_URL_CUSTOM || '';
                url = baseUrl.replace(/\/$/, '') + '/chat/completions';
            } else {
                url = 'https://openrouter.ai/api/v1/chat/completions';
            }

            headers = {
                'Content-Type': 'application/json',
                ...(apiKey && { 'Authorization': `Bearer ${apiKey}` }),
                ...(provider === 'openrouter' && { 'HTTP-Referer': window.location.origin })
            };

            payload = {
                model: modelName,
                messages: [{ role: 'user', content: `${systemPrompt}\n\n${userPrompt}` }]
            };

            // Use proper response format for each provider
            if (isCustom) {
                // LMStudio and similar require json_schema format
                payload.response_format = {
                    type: 'json_schema',
                    json_schema: this._constructJsonSchema(generationConfig)
                };
            } else {
                // OpenRouter supports json_object
                payload.response_format = { type: 'json_object' };
            }

            if (temp !== undefined && temp !== 0.7) payload.temperature = temp;
            if (maxTokens && maxTokens !== 1000) payload.max_tokens = maxTokens;
            if (topP !== undefined && topP !== 1.0) payload.top_p = topP;
        }

        const options = {
            method: 'POST',
            headers,
            body: JSON.stringify(payload)
        };
        const fetchResult = await this._fetchWithRetry(url, options, payload, 3, 0, null);

        if (!fetchResult.ok) {
            const text = fetchResult.text || 'Could not retrieve error details.';
            throw new Error(`HTTP ${fetchResult.status}: ${text}`);
        }

        return { result: await fetchResult.res.json(), request: { url, payload } };
    },

    /**
     * Helper to parse test response based on provider format.
     */
    _parseTestResponse(provider, result, schema) {
        let contentStr = '';
        try {
            if (provider === 'gemini') {
                contentStr = result?.candidates?.[0]?.content?.parts?.[0]?.text || '';
            } else {
                contentStr = result?.choices?.[0]?.message?.content || '';
            }

            contentStr = contentStr.trim();
            const match = /```(?:json)?\s*([\s\S]*?)\s*```/.exec(contentStr);
            if (match) contentStr = match[1];

            if (!contentStr) {
                throw new Error("Empty test response content");
            }

            const parsed = JSON.parse(contentStr);

            if (parsed && schema) {
                const { isValid, errors } = validate(parsed, schema);
                if (!isValid) {
                    // In a test context, we might not want to throw, but returning an empty array
                    // will likely cause the test to fail, which is desired.
                    console.error("Test response schema validation failed:", errors);
                    return [];
                }
            }

            // Handle wrapped responses (common in OpenAI schema-based responses)
            if (parsed.items && Array.isArray(parsed.items)) return parsed.items;
            return Array.isArray(parsed) ? parsed : [];
        } catch (e) {
            console.error("Failed to parse AI test response:", {
                provider,
                error: e.message,
                stack: e.stack,
                contentStr,
                fullResult: result
            });
            return [];
        }
    },

    /**
     * Helper to extract raw content from response.
     */
    _extractRawContent(result, provider) {
        if (provider === 'gemini') {
            return result.candidates?.[0]?.content?.parts?.[0]?.text || '';
        }
        return result.choices?.[0]?.message?.content || '';
    },

    /**
     * Classified error handling for different HTTP status codes.
     * @param {number} status
     * @param {string} text
     * @returns {Error}
     */
    _getClassifiedError(status, text) {
        let details = "";
        try {
            const json = JSON.parse(text);
            details = json.error?.message || json.message || text;
        } catch (e) {
            details = text;
        }

        switch (status) {
            case 401:
                return new Error(`Authentication Error: Invalid API Key. ${details}`);
            case 403:
                return new Error(`Forbidden: You do not have permission or quota. ${details}`);
            case 404:
                return new Error(`Not Found: The requested model or endpoint was not found. ${details}`);
            case 429:
                return new Error(`Rate Limit Exceeded: Please wait before making more requests. ${details}`);
            case 500:
                return new Error(`Internal Server Error: The API provider encountered an error. ${details}`);
            case 502:
                return new Error(`Bad Gateway: The API provider is experiencing connection issues. ${details}`);
            case 503:
                return new Error(`Service Unavailable: The API provider is temporarily overloaded or down. ${details}`);
            case 504:
                return new Error(`Gateway Timeout: The API provider took too long to respond. ${details}`);
            default:
                return new Error(`API Error ${status}: ${details || 'Unknown error'}`);
        }
    }
};
