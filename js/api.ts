import { Config } from './config.js';
import { Logger, type RequestLogEntry } from './logger.js';
import type { SchemaDefinition } from './schema-validator.js';
import { ROLE_DESCRIPTIONS, type DuplicateGroup } from './state.js';
import { deepClone } from './utils.js';
import {
    constructMultipartContent,
    prepareProviderRequest,
    redactHeaders,
    testProviderConnection,
    type ConnectionUiCallback,
    type FetchRetryResult,
    type LogHook,
    type MultipartContentPart,
    type PreparedRequest
} from './api/providers.js';
import {
    constructJsonSchema,
    extractPartialJson,
    extractRawContent,
    getClassifiedError,
    parseProviderResponse,
    parseTestResponse,
    type GenerationConfig,
    type GlobalPrompt,
    type JsonSchemaWrapper,
    type ProviderResponseEnvelope
} from './api/response-parser.js';
import {
    makeTestRequest,
    runBenchmark,
    testDupeFinder,
    testModel,
    testSuggestions,
    testTemplates,
    type BenchmarkPhaseResult,
    type BenchmarkProgressCallback,
    type BenchmarkRuntimeDeps,
    type BenchmarkSummary,
    type ModelTestStats,
    type TestModelCallbackEvent
} from './api/benchmarks.js';

interface QueuedTask<T = unknown> {
    taskFn: () => Promise<T>;
    abortSignal?: AbortSignal;
    resolve: (value: T) => void;
    reject: (reason?: unknown) => void;
}

export interface ApiRequestEnvelope {
    result: ProviderResponseEnvelope;
    elapsed?: number;
    request: {
        url: string;
        headers: Record<string, string>;
        payload: Record<string, unknown>;
    };
}

export interface StreamProgressEvent {
    text: string;
    elapsed: number;
    usage?: Record<string, unknown>;
}

export interface SuggestItemResult {
    name: string;
    instruction: string;
}

export interface CategoryRoleResult {
    role: string;
    type: string;
    confidence: number;
}

export interface DuplicateResolutionOptions {
    batchSize?: number;
    parallelRequests?: number;
    cooldownMs?: number;
}

function isAbortOrTimeout(err: Error): boolean {
    return err.name === 'AbortError' || err.name === 'TimeoutError';
}

function sleepWithAbort(ms: number, signal?: AbortSignal | null): Promise<void> {
    if (!signal) {
        return new Promise((resolve) => setTimeout(resolve, ms));
    }
    if (signal.aborted) {
        const reason = signal.reason instanceof Error ? signal.reason : new Error('Request timed out or was aborted.');
        return Promise.reject(reason);
    }
    return new Promise((resolve, reject) => {
        const onAbort = () => {
            clearTimeout(timer);
            const reason = signal.reason instanceof Error ? signal.reason : new Error('Request timed out or was aborted.');
            reject(reason);
        };
        const timer = setTimeout(() => {
            signal.removeEventListener('abort', onAbort);
            resolve();
        }, ms);
        signal.addEventListener('abort', onAbort, { once: true });
    });
}

export const Api = {
    activeController: null as AbortController | null,

    _requestQueue: [] as QueuedTask<any>[],
    _activeRequests: 0,
    _requestCache: new Map<string, ApiRequestEnvelope>(),

    _enqueueRequest<T>(taskFn: () => Promise<T>, abortSignal?: AbortSignal): Promise<T> {
        return new Promise<T>((resolve, reject) => {
            this._requestQueue.push({ taskFn, abortSignal, resolve, reject });
            this._processQueue();
        });
    },

    _processQueue(): void {
        const limit = Config.MAX_CONCURRENT_API_REQUESTS || 3;
        while (this._activeRequests < limit && this._requestQueue.length > 0) {
            const next = this._requestQueue.shift();
            if (!next) break;

            const { taskFn, abortSignal, resolve, reject } = next;

            if (abortSignal && abortSignal.aborted) {
                reject(new Error('Request timed out or was aborted.'));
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

    _generateCacheKey(globalPrompt: GlobalPrompt, userPrompt: string, config?: GenerationConfig): string {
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
            customUrl: provider === 'custom' ? Config.API_URL_CUSTOM || '' : '',
            model,
            globalPrompt,
            userPrompt,
            configParts
        });
    },

    _enforceCacheLimit(): void {
        const maxSize = Config.API_CACHE_MAX_SIZE || 50;
        while (this._requestCache.size > maxSize) {
            const oldestKey = this._requestCache.keys().next().value;
            if (oldestKey === undefined) break;
            this._requestCache.delete(oldestKey);
        }
    },

    _redactHeaders(headers: Record<string, string> = {}): Record<string, string> {
        return redactHeaders(headers);
    },

    logRequest(url: string, payload: unknown, headers: Record<string, string> = {}): string {
        const logEntry: RequestLogEntry = {
            id: Date.now() + Math.random().toString(36).slice(2, 7),
            createdAt: Date.now(),
            timestamp: new Date().toLocaleTimeString(),
            url: String(url || '').replace(/([?&])key=[^&]+/gi, '$1key=****'),
            payload: deepClone(payload),
            headers: this._redactHeaders(headers),
            status: 'pending',
            response: null,
            error: null,
            duration: 0,
            startTime: performance.now()
        };

        Logger.logRequest(logEntry).catch((e) => console.error('Failed to persist log:', e));
        return logEntry.id;
    },

    logResponse(id: string, response: unknown, error: string | null = null): void {
        Logger.logResponse(id, response, error).catch((e) => console.error('Failed to update log:', e));
    },

    getLogs(): RequestLogEntry[] {
        return [];
    },

    clearLogs(): void {
        Logger.clear().catch((e) => console.error('Failed to clear logs:', e));
    },

    async _fetchWithRetry(
        url: string,
        options: RequestInit,
        payload: unknown = null,
        maxRetries = 3,
        attempt = 0,
        logHook: LogHook | null = null
    ): Promise<FetchRetryResult> {
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
            throw new Error('No internet connection detected. Please check your network and try again.');
        }

        let logId: string | null = null;
        if (logHook && payload) {
            logId = logHook.logRequest(url, payload, (options.headers as Record<string, string>) || {});
        }

        try {
            const res = await fetch(url, options);

            if (res.ok) {
                return { ok: true, res, logId };
            }

            let lastText = '';
            try {
                if (typeof res.clone === 'function') {
                    lastText = await res.clone().text();
                } else if (typeof res.text === 'function') {
                    lastText = await res.text();
                }
            } catch {
                // Ignore body read failures on error responses
            }

            if (logHook && logId) {
                logHook.logResponse(logId, lastText, `HTTP ${res.status}`);
            }

            if (attempt < maxRetries && (res.status === 429 || res.status === 503)) {
                let delay = Math.pow(2, attempt) * 1000;

                const retryAfter = res.headers?.get?.('Retry-After');
                if (retryAfter) {
                    const seconds = parseInt(retryAfter, 10);
                    if (!Number.isNaN(seconds)) {
                        delay = seconds * 1000;
                    } else {
                        const date = new Date(retryAfter);
                        if (!Number.isNaN(date.getTime())) {
                            delay = Math.max(0, date.getTime() - Date.now());
                        }
                    }
                    delay = Math.min(Math.max(delay, 0), 60000);
                }

                console.warn(
                    `API request failed with ${res.status}. Retrying in ${delay}ms... (Attempt ${attempt + 1}/${maxRetries})`
                );
                await sleepWithAbort(delay, options.signal);
                return this._fetchWithRetry(url, options, payload, maxRetries, attempt + 1, logHook);
            }

            return { ok: false, res, logId, status: res.status, text: lastText };
        } catch (error) {
            const err = error instanceof Error ? error : new Error(String(error));
            if (isAbortOrTimeout(err)) {
                if (logHook && logId) {
                    logHook.logResponse(logId, err.message, err.name);
                }
                throw err;
            }
            console.error(`Attempt ${attempt + 1} failed:`, err);

            if (logHook && logId) {
                logHook.logResponse(logId, err.message, 'Fetch Error');
            }

            if (attempt >= maxRetries) throw err;

            const delay = Math.pow(2, attempt) * 1000;
            await sleepWithAbort(delay, options.signal);
            return this._fetchWithRetry(url, options, payload, maxRetries, attempt + 1, logHook);
        }
    },

    async _makeRequest(
        globalPrompt: GlobalPrompt,
        userPrompt: string,
        generationConfig?: GenerationConfig,
        abortPrevious = true
    ): Promise<ApiRequestEnvelope> {
        if (abortPrevious && this.activeController) this.activeController.abort();
        const controller = new AbortController();
        if (abortPrevious) this.activeController = controller;

        const cacheKey = this._generateCacheKey(globalPrompt, userPrompt, generationConfig);
        if (Config.ENABLE_PROMPT_CACHING && this._requestCache.has(cacheKey)) {
            const cachedResult = this._requestCache.get(cacheKey)!;
            const clonedResult = deepClone(cachedResult);
            if (clonedResult.result && clonedResult.result.usage) {
                clonedResult.result.usage.cached = true;
                clonedResult.result.usage.cost = 0;
            }
            console.log('[Api] Cache hit for prompt:', userPrompt);
            return clonedResult;
        }

        return this._enqueueRequest(async () => {
            try {
                const { url, payload, headers } = this._prepareRequest(globalPrompt, userPrompt, generationConfig);
                const makeRequest = async (currentPayload: Record<string, unknown>) => {
                    const options: RequestInit = {
                        method: 'POST',
                        headers,
                        body: JSON.stringify(currentPayload),
                        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30000)])
                    };

                    const fetchResult = await this._fetchWithRetry(url, options, currentPayload, 3, 0, this);
                    if (fetchResult.ok) {
                        const json = (await fetchResult.res.json()) as ProviderResponseEnvelope;
                        if (fetchResult.logId) this.logResponse(fetchResult.logId, json);
                        return { ok: true as const, json };
                    }
                    return fetchResult;
                };

                let reqResult = await makeRequest(payload);

                if (!reqResult.ok && reqResult.status === 400 && payload.response_format) {
                    const errText = reqResult.text;
                    if (errText.includes("must be 'json_schema' or 'text'")) {
                        console.warn('LMStudio strict JSON mode detected, retrying with json_schema...');
                        const schema = this._constructJsonSchema(generationConfig);
                        payload.response_format = { type: 'json_schema', json_schema: schema };
                        reqResult = await makeRequest(payload);
                    } else if (
                        errText.includes('JSON mode') ||
                        errText.includes('not supported') ||
                        errText.includes('INVALID_ARGUMENT')
                    ) {
                        console.warn('JSON mode failed, retrying without response_format...');
                        delete payload.response_format;
                        reqResult = await makeRequest(payload);
                    }
                }

                if (!reqResult.ok) {
                    throw this._getClassifiedError(reqResult.status, reqResult.text);
                }

                const result = reqResult.json;
                const finalResult: ApiRequestEnvelope = {
                    result,
                    request: { url, headers: this._redactHeaders(headers), payload }
                };

                if (Config.ENABLE_PROMPT_CACHING) {
                    this._requestCache.set(cacheKey, deepClone(finalResult));
                    this._enforceCacheLimit();
                }

                return finalResult;
            } catch (error) {
                const err = error instanceof Error ? error : new Error(String(error));
                if (isAbortOrTimeout(err)) throw new Error('Request timed out or was aborted.', { cause: error });
                console.error('Error calling LLM API:', err);
                throw err;
            } finally {
                if (abortPrevious && this.activeController === controller) this.activeController = null;
            }
        }, controller.signal);
    },

    async _makeStreamingRequest(
        globalPrompt: GlobalPrompt,
        userPrompt: string,
        generationConfig?: GenerationConfig,
        onProgress?: (event: StreamProgressEvent) => void,
        abortPrevious = true
    ): Promise<ApiRequestEnvelope> {
        if (abortPrevious && this.activeController) this.activeController.abort();
        const controller = new AbortController();
        if (abortPrevious) this.activeController = controller;

        const cacheKey = this._generateCacheKey(globalPrompt, userPrompt, generationConfig);
        if (Config.ENABLE_PROMPT_CACHING && this._requestCache.has(cacheKey)) {
            const cachedResult = this._requestCache.get(cacheKey)!;
            const clonedResult = deepClone(cachedResult);
            if (clonedResult.result && clonedResult.result.usage) {
                clonedResult.result.usage.cached = true;
                clonedResult.result.usage.cost = 0;
            }
            console.log('[Api] Cache hit (streaming) for prompt:', userPrompt);

            if (onProgress) {
                onProgress({
                    text: String(clonedResult.result.text || ''),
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
                payload.stream = true;

                const makeStreamingRequest = async (currentPayload: Record<string, unknown>) => {
                    const options: RequestInit = {
                        method: 'POST',
                        headers,
                        body: JSON.stringify(currentPayload),
                        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(60000)])
                    };
                    const fetchResult = await this._fetchWithRetry(url, options, currentPayload, 3, 0, this);
                    if (fetchResult.ok) {
                        return { ok: true as const, body: fetchResult.res.body, logId: fetchResult.logId };
                    }
                    return fetchResult;
                };

                let reqResult = await makeStreamingRequest(payload);

                if (!reqResult.ok && reqResult.status === 400 && payload.response_format) {
                    const errText = reqResult.text;
                    if (errText.includes("must be 'json_schema' or 'text'")) {
                        console.warn('LMStudio strict JSON mode detected (streaming), retrying with json_schema...');
                        const schema = this._constructJsonSchema(generationConfig);
                        payload.response_format = { type: 'json_schema', json_schema: schema };
                        reqResult = await makeStreamingRequest(payload);
                    } else if (
                        errText.includes('JSON mode') ||
                        errText.includes('not supported') ||
                        errText.includes('INVALID_ARGUMENT')
                    ) {
                        console.warn('JSON mode failed, retrying without response_format...');
                        delete payload.response_format;
                        reqResult = await makeStreamingRequest(payload);
                    }
                }

                if (!reqResult.ok) {
                    throw this._getClassifiedError(reqResult.status, reqResult.text);
                }

                if (!reqResult.body) {
                    throw new Error('Streaming response body is unavailable.');
                }

                const reader = reqResult.body.getReader();
                const decoder = new TextDecoder();
                let accumulatedText = '';
                let buffer = '';
                let streamUsage: Record<string, unknown> | null = null;

                const processSseLine = (rawLine: string) => {
                    const line = rawLine.trimEnd();
                    if (!line.startsWith('data:')) return;
                    const data = line.slice(5).trim();
                    if (!data || data === '[DONE]') return;

                    try {
                        const parsed = JSON.parse(data) as ProviderResponseEnvelope;
                        if (parsed.usage) {
                            streamUsage = parsed.usage;
                        }
                        const content =
                            parsed.choices?.[0]?.delta?.content ||
                            parsed.candidates?.[0]?.content?.parts?.[0]?.text ||
                            '';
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
                        console.debug('Failed to parse SSE chunk:', data, e);
                    }
                };

                try {
                    while (true) {
                        const { done, value } = await reader.read();
                        if (done) break;

                        buffer += decoder.decode(value, { stream: true });
                        const lines = buffer.split('\n');
                        buffer = lines.pop() ?? '';

                        for (const line of lines) {
                            processSseLine(line);
                        }
                    }

                    buffer += decoder.decode();
                    if (buffer.trim()) {
                        processSseLine(buffer);
                    }
                } catch (streamErr) {
                    if (reqResult.logId) {
                        const msg = streamErr instanceof Error ? streamErr.message : String(streamErr);
                        this.logResponse(reqResult.logId, accumulatedText || null, msg);
                    }
                    throw streamErr;
                } finally {
                    reader.cancel().catch(() => {});
                }

                const resultObj: ProviderResponseEnvelope = { text: accumulatedText };
                if (streamUsage) {
                    resultObj.usage = streamUsage;
                }

                if (reqResult.logId) {
                    this.logResponse(reqResult.logId, resultObj);
                }

                const finalResult: ApiRequestEnvelope = {
                    result: resultObj,
                    elapsed: Date.now() - startTime,
                    request: { url, headers: this._redactHeaders(headers), payload }
                };

                if (Config.ENABLE_PROMPT_CACHING) {
                    this._requestCache.set(cacheKey, deepClone(finalResult));
                    this._enforceCacheLimit();
                }

                return finalResult;
            } catch (error) {
                const err = error instanceof Error ? error : new Error(String(error));
                if (isAbortOrTimeout(err)) throw new Error('Request timed out or was aborted.', { cause: error });
                console.error('Error calling LLM API (streaming):', err);
                throw err;
            } finally {
                if (abortPrevious && this.activeController === controller) this.activeController = null;
            }
        }, controller.signal);
    },

    async generateWildcards(
        globalPrompt: string,
        categoryPath: string,
        existingWords: string[],
        customInstructions: string,
        _systemPrompt?: string,
        guidance = '',
        count = 20
    ): Promise<string[]> {
        const readablePath = categoryPath.replace(/\//g, ' > ').replace(/_/g, ' ');
        const sysPrompt = globalPrompt.replace('{category}', readablePath).replace(/{count}/g, String(count));
        let userPrompt = `Category Path: '${readablePath}'\nExisting Wildcards: ${existingWords.slice(0, 50).join(', ')}\nCustom Instructions: "${customInstructions.trim()}"`;

        if (guidance) {
            userPrompt += `\n\nAd-hoc Guidance: "${guidance.trim()}"`;
        }

        const generationConfig: GenerationConfig = {
            responseMimeType: 'application/json',
            responseSchema: { type: 'ARRAY', items: { type: 'STRING' } }
        };

        const { result } = await this._makeRequest(sysPrompt, userPrompt, generationConfig);
        return this._parseResponse(result, generationConfig.responseSchema) as string[];
    },

    async suggestItems(
        parentPath: string,
        structure: Record<string, unknown>,
        suggestItemPrompt: string,
        parentInstruction = '',
        guidance = '',
        count = 20,
        abortPrevious = true
    ): Promise<{ suggestions: SuggestItemResult[]; request: ApiRequestEnvelope['request'] }> {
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

        const generationConfig: GenerationConfig = {
            responseMimeType: 'application/json',
            responseSchema: {
                type: 'ARRAY',
                items: {
                    type: 'OBJECT',
                    properties: {
                        name: {
                            type: 'STRING',
                            description:
                                "A unique, descriptive name for a new sub-category. MUST use underscores_between_words. MUST NOT be a generic placeholder. MUST NOT contain the parent category's name."
                        },
                        instruction: {
                            type: 'STRING',
                            description: "A brief, helpful description of the item's purpose."
                        }
                    },
                    required: ['name', 'instruction']
                }
            }
        };

        const { result, request } = await this._makeRequest(globalPrompt, userPrompt, generationConfig, abortPrevious);
        return {
            suggestions: this._parseResponse(result, generationConfig.responseSchema) as SuggestItemResult[],
            request
        };
    },

    async generateTemplates(
        pathMap: Record<string, string>,
        instructions: string,
        templatePrompt: string,
        guidance = '',
        count = 20
    ): Promise<string[]> {
        const leafNames = Object.keys(pathMap);
        const leafList = leafNames.map((name) => `~~${name}~~`).join(', ');

        const globalPromptParts = [
            { text: templatePrompt.replace(/{count}/g, String(count)), cache: true },
            { text: `AVAILABLE WILDCARD CATEGORIES:\n${leafList}`, cache: true }
        ];

        let userPrompt = `INSTRUCTIONS: ${instructions}`;
        if (guidance) {
            userPrompt += `\n\nAd-hoc Guidance: "${guidance.trim()}"`;
        }

        const generationConfig: GenerationConfig = {
            responseMimeType: 'application/json',
            responseSchema: { type: 'ARRAY', items: { type: 'STRING' } }
        };

        const { result } = await this._makeRequest(globalPromptParts, userPrompt, generationConfig);
        let templates = this._parseResponse(result, generationConfig.responseSchema) as string[];

        const validLeaves = new Set(leafNames);
        const seen = new Set<string>();

        templates = templates.filter((raw) => {
            const t = String(raw).trim();
            if (!t || seen.has(t)) return false;
            seen.add(t);

            const placeholders = t.match(/~~([^~]+)~~|__([^_]+)__/g) || [];
            if (placeholders.length < 2) {
                console.warn(`Template rejected (fewer than 2 placeholders): "${t}"`);
                return false;
            }

            return placeholders.every((p) => {
                const leafName = p.replace(/~~|__/g, '');
                const isValid = validLeaves.has(leafName);
                if (!isValid) {
                    console.warn(
                        `Template rejected (invalid placeholder '${leafName}'): "${t}" - Valid leaves:`,
                        Array.from(validLeaves)
                    );
                }
                return isValid;
            });
        });

        return templates.map((t) =>
            String(t).replace(/(?:~~(.+?)~~|__(.+?)__)/g, (match, p1: string | undefined, p2: string | undefined) => {
                const leafName = p1 || p2 || '';
                const fullPath = pathMap[leafName];
                return fullPath ? `~~${fullPath}~~` : match;
            })
        );
    },

    async analyzeCategories(
        unknownCategories: Array<{ nodeId: string; path: string }>,
        onProgress?: (progress: { processed: number }) => void
    ): Promise<Record<string, CategoryRoleResult>> {
        if (!unknownCategories || unknownCategories.length === 0) return {};

        const results: Record<string, CategoryRoleResult> = {};
        const batchSize = 20;

        const roleDefinitions = Object.entries(ROLE_DESCRIPTIONS)
            .map(([role, desc]) => `- ${role}: ${desc}`)
            .join('\n');

        const systemPrompt = `You are a semantic classifier for image generation prompt categories.
Classify each category path into ONE of these roles:
${roleDefinitions}

Return a JSON array with your classifications. Be concise.`;

        const generationConfig: GenerationConfig = {
            responseMimeType: 'application/json',
            responseSchema: {
                type: 'ARRAY',
                items: {
                    type: 'OBJECT',
                    properties: {
                        nodeId: { type: 'STRING', description: 'The category node ID' },
                        role: {
                            type: 'STRING',
                            description: 'One of: Subject, Location, Style, Modifier, Wearable, Object, Action'
                        },
                        type: { type: 'STRING', description: 'Subtype like Person, Creature, Indoor, Artistic, etc.' }
                    },
                    required: ['nodeId', 'role']
                }
            }
        };

        const validRoles = ['Subject', 'Location', 'Style', 'Modifier', 'Wearable', 'Object', 'Action'];
        const validRolesMap = new Map(validRoles.map((r) => [r.toLowerCase(), r]));

        for (let i = 0; i < unknownCategories.length; i += batchSize) {
            const batch = unknownCategories.slice(i, i + batchSize);
            const categoryList = batch
                .map(({ nodeId, path }) => `- ID: ${nodeId} | Path: ${path.replace(/\//g, ' > ').replace(/_/g, ' ')}`)
                .join('\n');

            const userPrompt = `Classify these ${batch.length} category paths:\n\n${categoryList}`;

            try {
                const { result } = await this._makeRequest(systemPrompt, userPrompt, generationConfig);
                const parsed = this._parseResponse(result, generationConfig.responseSchema);

                if (Array.isArray(parsed)) {
                    for (const item of parsed as Array<{ nodeId?: string; role?: string; type?: string }>) {
                        if (item.nodeId && item.role) {
                            const foundOriginal = validRolesMap.get(item.role.toLowerCase());
                            if (foundOriginal) {
                                results[item.nodeId] = {
                                    role: foundOriginal,
                                    type: item.type || 'General',
                                    confidence: 0.75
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
            }
        }

        return results;
    },

    async pickBestCategoryForDuplicates(
        duplicates: DuplicateGroup[],
        options: DuplicateResolutionOptions = {},
        onProgress: ((progress: { processed: number; total: number }) => void) | null = null
    ): Promise<Map<string, string>> {
        const { batchSize = 10, parallelRequests = 1, cooldownMs = 0 } = options;
        const decisions = new Map<string, string>();

        if (!duplicates || duplicates.length === 0) return decisions;

        const batches: DuplicateGroup[][] = [];
        for (let i = 0; i < duplicates.length; i += batchSize) {
            batches.push(duplicates.slice(i, i + batchSize));
        }

        const systemPrompt = Config.DEFAULT_DEDUPLICATE_PROMPT;

        const generationConfig: GenerationConfig = {
            responseMimeType: 'application/json',
            responseSchema: {
                type: 'ARRAY',
                items: {
                    type: 'OBJECT',
                    properties: {
                        wildcard: { type: 'STRING', description: 'The normalized duplicate wildcard' },
                        keep_path: {
                            type: 'STRING',
                            description: 'Full path to the category that should keep this wildcard'
                        }
                    },
                    required: ['wildcard', 'keep_path']
                }
            }
        };

        let processed = 0;

        for (let i = 0; i < batches.length; i += parallelRequests) {
            const parallelBatches = batches.slice(i, i + parallelRequests);

            const batchPromises = parallelBatches.map(async (batch) => {
                const batchPrompt = batch
                    .map((d) => {
                        const uniquePaths = new Set<string>();
                        const pathOptions: string[] = [];
                        for (const l of d.locations) {
                            if (!uniquePaths.has(l.path)) {
                                uniquePaths.add(l.path);
                                pathOptions.push(`  - ${l.path.replace(/\//g, ' > ').replace(/_/g, ' ')}`);
                            }
                        }
                        return `Wildcard: "${d.normalized}"\nFound in:\n${pathOptions.join('\n')}`;
                    })
                    .join('\n\n');

                const userPrompt = `Please analyze these ${batch.length} duplicate wildcards and pick the best category for each:\n\n${batchPrompt}`;

                try {
                    const { result } = await this._makeRequest(systemPrompt, userPrompt, generationConfig, false);
                    const parsed = this._parseResponse(result, generationConfig.responseSchema);

                    if (Array.isArray(parsed)) {
                        (parsed as Array<{ wildcard?: string; keep_path?: string }>).forEach((item) => {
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
                    processed += batch.length;
                    if (onProgress) {
                        onProgress({ processed, total: duplicates.length });
                    }
                }
            });

            await Promise.all(batchPromises);

            if (cooldownMs > 0 && i + parallelRequests < batches.length) {
                await new Promise((resolve) => setTimeout(resolve, cooldownMs));
            }
        }

        return decisions;
    },

    async testConnection(
        provider: string,
        uiCallback?: ConnectionUiCallback | null,
        explicitKey: string | null = null
    ): Promise<unknown[]> {
        return testProviderConnection(provider, uiCallback, explicitKey, this._fetchWithRetry.bind(this));
    },

    _prepareRequest(
        globalPrompt: GlobalPrompt,
        userPrompt: string,
        generationConfig: GenerationConfig = {}
    ): PreparedRequest {
        return prepareProviderRequest(globalPrompt, userPrompt, generationConfig, {
            constructMultipartContent: this._constructMultipartContent.bind(this),
            constructJsonSchema: this._constructJsonSchema.bind(this)
        });
    },

    _constructMultipartContent(
        globalPrompt: GlobalPrompt,
        userPrompt: string,
        model: string
    ): MultipartContentPart[] {
        return constructMultipartContent(globalPrompt, userPrompt, model);
    },

    _extractPartialJson(str: string): unknown {
        return extractPartialJson(str);
    },

    _parseResponse(result: ProviderResponseEnvelope | null | undefined, schema?: SchemaDefinition): unknown {
        const endpoint =
            Config.API_ENDPOINT ||
            (typeof document !== 'undefined'
                ? (document.getElementById('api-endpoint') as HTMLSelectElement | null)?.value
                : '') ||
            'openrouter';
        return parseProviderResponse(result, schema, endpoint, this._extractPartialJson.bind(this));
    },

    _constructJsonSchema(generationConfig?: GenerationConfig): JsonSchemaWrapper {
        return constructJsonSchema(generationConfig);
    },

    _benchmarkDeps(): BenchmarkRuntimeDeps {
        return {
            fetchWithRetry: this._fetchWithRetry.bind(this),
            constructJsonSchema: this._constructJsonSchema.bind(this),
            parseTestResponse: this._parseTestResponse.bind(this),
            extractRawContent: this._extractRawContent.bind(this),
            redactHeaders: this._redactHeaders.bind(this),
            makeTestRequest: this._makeTestRequest.bind(this),
            testModel: this.testModel.bind(this),
            testSuggestions: this.testSuggestions.bind(this),
            testTemplates: this.testTemplates.bind(this),
            testDupeFinder: this.testDupeFinder.bind(this)
        };
    },

    async testModel(
        provider: string,
        apiKey: string,
        modelName: string,
        uiCallback?: (event: TestModelCallbackEvent) => void
    ): Promise<ModelTestStats> {
        return testModel(provider, apiKey, modelName, uiCallback, this._benchmarkDeps());
    },

    async testSuggestions(provider: string, apiKey: string, modelName: string): Promise<BenchmarkPhaseResult> {
        return testSuggestions(provider, apiKey, modelName, this._benchmarkDeps());
    },

    async testTemplates(provider: string, apiKey: string, modelName: string): Promise<BenchmarkPhaseResult> {
        return testTemplates(provider, apiKey, modelName, this._benchmarkDeps());
    },

    async testDupeFinder(provider: string, apiKey: string, modelName: string): Promise<BenchmarkPhaseResult> {
        return testDupeFinder(provider, apiKey, modelName, this._benchmarkDeps());
    },

    async runBenchmark(
        provider: string,
        apiKey: string,
        modelName: string,
        onProgress: BenchmarkProgressCallback = () => {}
    ): Promise<BenchmarkSummary> {
        return runBenchmark(provider, apiKey, modelName, onProgress, this._benchmarkDeps());
    },

    async _makeTestRequest(
        provider: string,
        apiKey: string,
        modelName: string,
        systemPrompt: string,
        userPrompt: string,
        generationConfig: GenerationConfig
    ): Promise<{ result: ProviderResponseEnvelope; request: { url: string; payload: Record<string, unknown> } }> {
        return makeTestRequest(provider, apiKey, modelName, systemPrompt, userPrompt, generationConfig, {
            fetchWithRetry: this._fetchWithRetry.bind(this),
            constructJsonSchema: this._constructJsonSchema.bind(this)
        });
    },

    _parseTestResponse(
        provider: string,
        result: ProviderResponseEnvelope | null | undefined,
        schema?: SchemaDefinition
    ): unknown[] {
        return parseTestResponse(provider, result, schema);
    },

    _extractRawContent(result: ProviderResponseEnvelope | null | undefined, provider: string): string {
        return extractRawContent(result, provider);
    },

    _getClassifiedError(status: number, text: string): Error {
        return getClassifiedError(status, text);
    }
};
