import YAML from 'yaml';
import { Config } from '../config.js';
import type { SchemaDefinition } from '../schema-validator.js';
import { formatGeminiModelPath, isValidHttpUrl, redactHeaders, type FetchWithRetryFn } from './providers.js';
import {
    constructJsonSchema,
    extractRawContent,
    parseTestResponse,
    type GenerationConfig,
    type ProviderResponseEnvelope
} from './response-parser.js';

export interface BenchmarkRuntimeDeps {
    fetchWithRetry: FetchWithRetryFn;
    constructJsonSchema?: typeof constructJsonSchema;
    parseTestResponse?: typeof parseTestResponse;
    extractRawContent?: typeof extractRawContent;
    redactHeaders?: typeof redactHeaders;
    makeTestRequest?: (
        provider: string,
        apiKey: string,
        modelName: string,
        systemPrompt: string,
        userPrompt: string,
        generationConfig: GenerationConfig
    ) => Promise<{ result: ProviderResponseEnvelope; request: { url: string; payload: Record<string, unknown> } }>;
    testModel?: (
        provider: string,
        apiKey: string,
        modelName: string,
        uiCallback?: (event: TestModelCallbackEvent) => void
    ) => Promise<ModelTestStats>;
    testSuggestions?: (provider: string, apiKey: string, modelName: string) => Promise<BenchmarkPhaseResult>;
    testTemplates?: (provider: string, apiKey: string, modelName: string) => Promise<BenchmarkPhaseResult>;
    testDupeFinder?: (provider: string, apiKey: string, modelName: string) => Promise<BenchmarkPhaseResult>;
}

export interface ModelTestStats {
    responseTime: number;
    modelName: string;
    supportsJson: boolean;
    provider: string;
    rawResponse: string;
    parsedContent: unknown;
    parsedCount: number;
    usage: Record<string, unknown> | null;
    request: {
        url: string;
        headers: Record<string, string>;
        payload: Record<string, unknown>;
    };
}

export interface TestModelCallbackEvent {
    success: boolean;
    stats?: ModelTestStats;
    error?: string;
    responseTime?: number;
}

export interface BenchmarkPhaseResult {
    success: boolean;
    error?: string;
    stats?: {
        responseTime: number;
        supportsJson?: boolean;
        validSchema?: boolean;
        parsedCount?: number;
        parsedContent?: unknown;
        rawResponse?: string;
        request?: unknown;
    };
}

export interface BenchmarkSummary {
    generate: TestModelCallbackEvent | null;
    suggestions: BenchmarkPhaseResult | null;
    templates: BenchmarkPhaseResult | null;
    dupeFinder: BenchmarkPhaseResult | null;
    totalTime: number;
    passCount: number;
    failCount: number;
}

export type BenchmarkProgressCallback = (event: {
    phase: 'generate' | 'suggestions' | 'templates' | 'dupeFinder';
    status: 'running' | 'complete';
    result?: TestModelCallbackEvent | BenchmarkPhaseResult | null;
}) => void;

function readCustomUrl(): string {
    if (typeof document !== 'undefined') {
        const el = document.getElementById('custom-api-url') as HTMLInputElement | null;
        if (el?.value) return el.value;
    }
    return Config?.API_URL_CUSTOM || '';
}

function getOriginHeader(): string {
    if (typeof window !== 'undefined' && window.location?.origin) {
        return window.location.origin;
    }
    return '';
}

/**
 * Helper to make a test request with explicit credentials.
 */
export async function makeTestRequest(
    provider: string,
    apiKey: string,
    modelName: string,
    systemPrompt: string,
    userPrompt: string,
    generationConfig: GenerationConfig,
    deps: BenchmarkRuntimeDeps
): Promise<{ result: ProviderResponseEnvelope; request: { url: string; payload: Record<string, unknown> } }> {
    const schemaBuilder = deps.constructJsonSchema || constructJsonSchema;
    let url: string;
    let headers: Record<string, string>;
    let payload: Record<string, unknown>;

    const temp = Config.MODEL_TEMPERATURE;
    const maxTokens = Config.MODEL_MAX_TOKENS;
    const topP = Config.MODEL_TOP_P;

    if (provider === 'gemini') {
        url = `https://generativelanguage.googleapis.com/v1beta/models/${formatGeminiModelPath(modelName)}:generateContent`;
        headers = {
            'Content-Type': 'application/json',
            'x-goog-api-key': apiKey
        };

        const geminiGenConfig: GenerationConfig = { ...generationConfig };
        if (temp !== undefined && temp !== 0.7) geminiGenConfig.temperature = temp;
        if (maxTokens && maxTokens !== 1000) geminiGenConfig.maxOutputTokens = maxTokens;
        if (topP !== undefined && topP !== 1.0) geminiGenConfig.topP = topP;

        payload = {
            contents: [
                { role: 'user', parts: [{ text: systemPrompt }] },
                { role: 'model', parts: [{ text: 'Understood.' }] },
                { role: 'user', parts: [{ text: userPrompt }] }
            ],
            generationConfig: geminiGenConfig
        };
    } else {
        const isCustom = provider === 'custom';
        const isGroq = provider === 'groq';
        if (isCustom) {
            const customUrl = readCustomUrl();
            if (!customUrl || !isValidHttpUrl(customUrl)) {
                throw new Error('Custom API URL must use http:// or https://.');
            }
            url = customUrl.replace(/\/$/, '') + '/chat/completions';
        } else if (isGroq) {
            url = 'https://api.groq.com/openai/v1/chat/completions';
        } else {
            url = 'https://openrouter.ai/api/v1/chat/completions';
        }

        headers = {
            'Content-Type': 'application/json',
            ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
            ...(provider === 'openrouter' ? { 'HTTP-Referer': getOriginHeader() } : {})
        };

        payload = {
            model: modelName,
            messages: [{ role: 'user', content: `${systemPrompt}\n\n${userPrompt}` }]
        };

        if (isCustom) {
            payload.response_format = {
                type: 'json_schema',
                json_schema: schemaBuilder(generationConfig)
            };
        } else {
            payload.response_format = { type: 'json_object' };
        }

        if (temp !== undefined && temp !== 0.7) payload.temperature = temp;
        if (maxTokens && maxTokens !== 1000) payload.max_tokens = maxTokens;
        if (topP !== undefined && topP !== 1.0) payload.top_p = topP;
    }

    const options: RequestInit = {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(30000)
    };
    const fetchResult = await deps.fetchWithRetry(url, options, payload, 3, 0, null);

    if (!fetchResult.ok) {
        const text = fetchResult.text || 'Could not retrieve error details.';
        throw new Error(`HTTP ${fetchResult.status}: ${text}`);
    }

    return {
        result: (await fetchResult.res.json()) as ProviderResponseEnvelope,
        request: { url, payload }
    };
}

/**
 * Tests the selected model with a realistic wildcard generation request.
 */
export async function testModel(
    provider: string,
    apiKey: string,
    modelName: string,
    uiCallback: ((event: TestModelCallbackEvent) => void) | undefined,
    deps: BenchmarkRuntimeDeps
): Promise<ModelTestStats> {
    const startTime = performance.now();
    const schemaBuilder = deps.constructJsonSchema || constructJsonSchema;
    const headerRedactor = deps.redactHeaders || redactHeaders;

    let testCategoryPath = 'CREATURES_and_BEINGS/Mythical_Fantasy';
    let testExistingItems = ['dragon', 'griffin', 'unicorn', 'fairy', 'goblin', 'troll'];
    let testInstruction = 'Legendary and fantasy creatures';

    try {
        const yamlResponse = await fetch('data/initial-data.yaml');
        if (yamlResponse.ok) {
            const yamlText = await yamlResponse.text();
            const doc = YAML.parseDocument(yamlText);
            const data = doc.toJS() as {
                CREATURES_and_BEINGS?: { Mythical_Fantasy?: string[] };
            } | null;

            if (data?.CREATURES_and_BEINGS?.Mythical_Fantasy) {
                testCategoryPath = 'CREATURES_and_BEINGS/Mythical_Fantasy';
                testExistingItems = data.CREATURES_and_BEINGS.Mythical_Fantasy || [];
                testInstruction = 'Legendary and fantasy creatures';
            }
        }
    } catch (e) {
        console.warn('Failed to load initial-data.yaml for test, using fallback data', e);
    }

    const readablePath = testCategoryPath.replace(/\//g, ' > ').replace(/_/g, ' ');
    const systemPrompt = Config.DEFAULT_SYSTEM_PROMPT.replace('{category}', readablePath).replace(/{count}/g, '20');
    const userPrompt = `Category Path: '${readablePath}'\nExisting Wildcards: ${testExistingItems.slice(0, 20).join(', ')}\nCustom Instructions: "${testInstruction}"`;

    try {
        let url = '';
        let headers: Record<string, string> = {};
        let payload: Record<string, unknown> = {};

        const temp = Config.MODEL_TEMPERATURE;
        const maxTokens = Config.MODEL_MAX_TOKENS;
        const topP = Config.MODEL_TOP_P;
        const topK = Config.MODEL_TOP_K ?? 0;

        if (provider === 'gemini') {
            url = `https://generativelanguage.googleapis.com/v1beta/models/${formatGeminiModelPath(modelName)}:generateContent`;
            headers = {
                'Content-Type': 'application/json',
                'x-goog-api-key': apiKey
            };

            const geminiGenConfig: GenerationConfig = {
                responseMimeType: 'application/json',
                responseSchema: { type: 'ARRAY', items: { type: 'STRING' } }
            };
            if (temp !== undefined && temp !== 0.7) geminiGenConfig.temperature = temp;
            if (maxTokens && maxTokens !== 1000) geminiGenConfig.maxOutputTokens = maxTokens;
            if (topP !== undefined && topP !== 1.0) geminiGenConfig.topP = topP;
            if (topK > 0) geminiGenConfig.topK = topK;

            payload = {
                contents: [
                    { role: 'user', parts: [{ text: systemPrompt }] },
                    { role: 'model', parts: [{ text: 'Understood.' }] },
                    { role: 'user', parts: [{ text: userPrompt }] }
                ],
                generationConfig: geminiGenConfig
            };
        } else if (provider === 'openrouter' || provider === 'groq' || provider === 'custom') {
            const isCustom = provider === 'custom';
            const isGroq = provider === 'groq';

            if (isCustom) {
                const customUrl = readCustomUrl();
                if (!customUrl || !isValidHttpUrl(customUrl)) {
                    throw new Error('Custom API URL must use http:// or https://.');
                }
                url = customUrl.replace(/\/$/, '') + '/chat/completions';
            } else if (isGroq) {
                url = 'https://api.groq.com/openai/v1/chat/completions';
            } else {
                url = 'https://openrouter.ai/api/v1/chat/completions';
            }

            headers = {
                'Content-Type': 'application/json',
                ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
                ...(provider === 'openrouter' ? { 'HTTP-Referer': getOriginHeader() } : {})
            };

            payload = {
                model: modelName,
                messages: [{ role: 'user', content: `${systemPrompt}\n\n${userPrompt}` }],
                response_format: { type: 'json_object' }
            };

            if (temp !== undefined && temp !== 0.7) payload.temperature = temp;
            if (maxTokens && maxTokens !== 1000) payload.max_tokens = maxTokens;
            if (topP !== undefined && topP !== 1.0) payload.top_p = topP;

            if (topK > 0) payload.top_k = topK;
            if (Config.MODEL_FREQUENCY_PENALTY !== 0) payload.frequency_penalty = Config.MODEL_FREQUENCY_PENALTY;
            if (Config.MODEL_PRESENCE_PENALTY !== 0) payload.presence_penalty = Config.MODEL_PRESENCE_PENALTY;
            if (Config.MODEL_REPETITION_PENALTY !== 1) payload.repetition_penalty = Config.MODEL_REPETITION_PENALTY;
            if (Config.MODEL_MIN_P > 0) payload.min_p = Config.MODEL_MIN_P;
            if (Config.MODEL_TOP_A > 0) payload.top_a = Config.MODEL_TOP_A;
            if (Config.MODEL_SEED > 0) payload.seed = Config.MODEL_SEED;

            const reasoning: Record<string, unknown> = {};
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

        const makeRequest = async (currentPayload: Record<string, unknown>) => {
            const options: RequestInit = {
                method: 'POST',
                headers,
                body: JSON.stringify(currentPayload),
                signal: AbortSignal.timeout(30000)
            };
            const fetchResult = await deps.fetchWithRetry(url, options, currentPayload, 3, 0, null);
            if (!fetchResult.ok) {
                return fetchResult;
            }
            return { ok: true as const, json: (await fetchResult.res.json()) as ProviderResponseEnvelope };
        };

        let reqResult = await makeRequest(payload);

        if (!reqResult.ok && reqResult.status === 400 && payload.response_format) {
            const errText = reqResult.text;
            if (errText.includes("must be 'json_schema' or 'text'")) {
                console.warn('LMStudio strict JSON mode detected, retrying with json_schema...');
                const schema = schemaBuilder({
                    responseSchema: { type: 'ARRAY', items: { type: 'STRING' } }
                });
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
        const duration = Math.round(performance.now() - startTime);

        if (!reqResult.ok) {
            let params = `HTTP ${reqResult.status}`;
            try {
                const errJson = JSON.parse(reqResult.text) as {
                    error?: { message?: string; metadata?: { raw?: string } };
                    message?: string;
                };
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
            } catch {
                params += `: ${reqResult.text}`;
            }
            throw new Error(params);
        }

        const result = reqResult.json;
        const message = result.choices?.[0]?.message;
        let rawContent = message?.content || result.candidates?.[0]?.content?.parts?.[0]?.text || '';

        if (message?.reasoning) {
            rawContent = `[Reasoning]\n${message.reasoning}\n\n[Content]\n${rawContent}`;
        } else if (message?.reasoning_content) {
            rawContent = `[Reasoning]\n${message.reasoning_content}\n\n[Content]\n${rawContent}`;
        }

        let parsedContent: unknown = null;
        let supportsJson = false;
        try {
            let contentToParse = rawContent;
            if (contentToParse.includes('[Content]\n')) {
                contentToParse = contentToParse.split('[Content]\n')[1] || '';
            }
            contentToParse = contentToParse.trim();

            const match = /```(?:json)?\s*([\s\S]*?)\s*```/.exec(contentToParse);
            if (match) {
                contentToParse = match[1];
            }

            parsedContent = JSON.parse(contentToParse);

            if (Array.isArray(parsedContent)) {
                supportsJson = parsedContent.length > 0;
            } else if (typeof parsedContent === 'object' && parsedContent !== null) {
                const record = parsedContent as Record<string, unknown>;
                if (Array.isArray(record.items)) {
                    parsedContent = record.items;
                    supportsJson = true;
                } else {
                    supportsJson = true;
                    const foundArray = Object.values(record).find((v) => Array.isArray(v));
                    if (foundArray) {
                        parsedContent = foundArray;
                    }
                }
            }
        } catch {
            supportsJson = rawContent.includes('[') && rawContent.includes(']');
        }

        const stats: ModelTestStats = {
            responseTime: duration,
            modelName,
            supportsJson,
            provider,
            rawResponse: rawContent,
            parsedContent,
            parsedCount: Array.isArray(parsedContent) ? parsedContent.length : 0,
            usage: result.usage || null,
            request: { url, headers: headerRedactor(headers), payload }
        };

        if (uiCallback) {
            uiCallback({ success: true, stats });
        }

        return stats;
    } catch (error) {
        const err = error instanceof Error ? error : new Error(String(error));
        const duration = Math.round(performance.now() - startTime);
        if (uiCallback) {
            uiCallback({ success: false, error: err.message, responseTime: duration });
        }
        throw err;
    }
}

export async function testSuggestions(
    provider: string,
    apiKey: string,
    modelName: string,
    deps: BenchmarkRuntimeDeps
): Promise<BenchmarkPhaseResult> {
    const startTime = performance.now();
    const requestRunner = deps.makeTestRequest || ((p, k, m, sp, up, gc) => makeTestRequest(p, k, m, sp, up, gc, deps));
    const responseParser = deps.parseTestResponse || parseTestResponse;
    const rawExtractor = deps.extractRawContent || extractRawContent;

    const basePrompt = Config.DEFAULT_SUGGEST_ITEM_PROMPT;
    const parentPath = 'CREATURES_and_BEINGS';
    const globalPrompt = basePrompt.replace('{parentPath}', parentPath).replace(/{count}/g, '20');

    const siblingStructure = {
        Mythical_Fantasy: { instruction: 'Dragons, unicorns, and fantasy creatures' },
        Animals: { instruction: 'Real-world animals' }
    };

    const userPrompt = `For context, here are the existing sibling items at the same level:\n${JSON.stringify(siblingStructure, null, 2)}\n\nPlease provide new suggestions for the '${parentPath}' category.`;

    const responseSchema: SchemaDefinition = {
        type: 'ARRAY',
        items: {
            type: 'OBJECT',
            properties: {
                name: { type: 'STRING' },
                instruction: { type: 'STRING' }
            },
            required: ['name', 'instruction']
        }
    };
    const generationConfig: GenerationConfig = {
        responseMimeType: 'application/json',
        responseSchema
    };

    try {
        const { result, request } = await requestRunner(
            provider,
            apiKey,
            modelName,
            globalPrompt,
            userPrompt,
            generationConfig
        );
        const duration = Math.round(performance.now() - startTime);

        const parsed = responseParser(provider, result, responseSchema) as Array<{ name?: string; instruction?: string }>;
        const isValidArray = Array.isArray(parsed) && parsed.length > 0;
        const hasCorrectShape = Boolean(isValidArray && parsed[0]?.name && parsed[0]?.instruction);

        return {
            success: true,
            stats: {
                responseTime: duration,
                supportsJson: isValidArray,
                validSchema: hasCorrectShape,
                parsedCount: isValidArray ? parsed.length : 0,
                parsedContent: parsed,
                rawResponse: rawExtractor(result, provider),
                request
            }
        };
    } catch (error) {
        const err = error instanceof Error ? error : new Error(String(error));
        return {
            success: false,
            error: err.message,
            stats: { responseTime: Math.round(performance.now() - startTime) }
        };
    }
}

export async function testTemplates(
    provider: string,
    apiKey: string,
    modelName: string,
    deps: BenchmarkRuntimeDeps
): Promise<BenchmarkPhaseResult> {
    const startTime = performance.now();
    const requestRunner = deps.makeTestRequest || ((p, k, m, sp, up, gc) => makeTestRequest(p, k, m, sp, up, gc, deps));
    const responseParser = deps.parseTestResponse || parseTestResponse;
    const rawExtractor = deps.extractRawContent || extractRawContent;

    const templatePrompt = Config.DEFAULT_TEMPLATE_PROMPT.replace(/{count}/g, '20');
    const pathMap: Record<string, string> = {
        A: 'CREATURES_and_BEINGS/Mythical_Fantasy',
        B: 'ACTIONS/Movement',
        C: 'PLACES/Natural_Environments'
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
    const responseSchema: SchemaDefinition = { type: 'ARRAY', items: { type: 'STRING' } };
    const generationConfig: GenerationConfig = {
        responseMimeType: 'application/json',
        responseSchema
    };

    try {
        const { result, request } = await requestRunner(
            provider,
            apiKey,
            modelName,
            templatePrompt,
            userPrompt,
            generationConfig
        );
        const duration = Math.round(performance.now() - startTime);

        const parsed = responseParser(provider, result, responseSchema);
        const isValidArray = Array.isArray(parsed) && parsed.length > 0;
        const hasValidTemplates =
            isValidArray && parsed.some((t) => /__[A-Z]+__|~~[A-Z]+~~/.test(String(t)));

        return {
            success: true,
            stats: {
                responseTime: duration,
                supportsJson: isValidArray,
                validSchema: Boolean(hasValidTemplates),
                parsedCount: isValidArray ? parsed.length : 0,
                parsedContent: parsed,
                rawResponse: rawExtractor(result, provider),
                request
            }
        };
    } catch (error) {
        const err = error instanceof Error ? error : new Error(String(error));
        return {
            success: false,
            error: err.message,
            stats: { responseTime: Math.round(performance.now() - startTime) }
        };
    }
}

export async function testDupeFinder(
    provider: string,
    apiKey: string,
    modelName: string,
    deps: BenchmarkRuntimeDeps
): Promise<BenchmarkPhaseResult> {
    const startTime = performance.now();
    const requestRunner = deps.makeTestRequest || ((p, k, m, sp, up, gc) => makeTestRequest(p, k, m, sp, up, gc, deps));
    const responseParser = deps.parseTestResponse || parseTestResponse;
    const rawExtractor = deps.extractRawContent || extractRawContent;

    const systemPrompt = Config.DEFAULT_DEDUPLICATE_PROMPT;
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

    const batchPrompt = mockDuplicates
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

    const userPrompt = `Please analyze these ${mockDuplicates.length} duplicate wildcards and pick the best category for each:\n\n${batchPrompt}`;
    const responseSchema: SchemaDefinition = {
        type: 'ARRAY',
        items: {
            type: 'OBJECT',
            properties: {
                wildcard: { type: 'STRING' },
                keep_path: { type: 'STRING' }
            },
            required: ['wildcard', 'keep_path']
        }
    };
    const generationConfig: GenerationConfig = {
        responseMimeType: 'application/json',
        responseSchema
    };

    try {
        const { result, request } = await requestRunner(
            provider,
            apiKey,
            modelName,
            systemPrompt,
            userPrompt,
            generationConfig
        );
        const duration = Math.round(performance.now() - startTime);

        const parsed = responseParser(provider, result, responseSchema) as Array<{
            wildcard?: string;
            keep_path?: string;
        }>;
        const isValidArray = Array.isArray(parsed) && parsed.length > 0;
        const hasCorrectShape = Boolean(isValidArray && parsed[0]?.wildcard && parsed[0]?.keep_path);

        return {
            success: true,
            stats: {
                responseTime: duration,
                supportsJson: isValidArray,
                validSchema: hasCorrectShape,
                parsedCount: isValidArray ? parsed.length : 0,
                parsedContent: parsed,
                rawResponse: rawExtractor(result, provider),
                request
            }
        };
    } catch (error) {
        const err = error instanceof Error ? error : new Error(String(error));
        return {
            success: false,
            error: err.message,
            stats: { responseTime: Math.round(performance.now() - startTime) }
        };
    }
}

/**
 * Runs a 4-phase benchmark across wildcard generation, suggestions, templates, and duplicate resolution.
 */
export async function runBenchmark(
    provider: string,
    apiKey: string,
    modelName: string,
    onProgress: BenchmarkProgressCallback = () => {},
    deps: BenchmarkRuntimeDeps
): Promise<BenchmarkSummary> {
    const runModel = deps.testModel || ((p, k, m, cb) => testModel(p, k, m, cb, deps));
    const runSuggestions = deps.testSuggestions || ((p, k, m) => testSuggestions(p, k, m, deps));
    const runTemplates = deps.testTemplates || ((p, k, m) => testTemplates(p, k, m, deps));
    const runDupes = deps.testDupeFinder || ((p, k, m) => testDupeFinder(p, k, m, deps));

    const results: BenchmarkSummary = {
        generate: null,
        suggestions: null,
        templates: null,
        dupeFinder: null,
        totalTime: 0,
        passCount: 0,
        failCount: 0
    };

    const startTotal = performance.now();

    onProgress({ phase: 'generate', status: 'running' });
    try {
        results.generate = await new Promise<TestModelCallbackEvent>((resolve, reject) => {
            let settled = false;
            const settle = (event: TestModelCallbackEvent) => {
                if (!settled) {
                    settled = true;
                    resolve(event);
                }
            };
            Promise.resolve(runModel(provider, apiKey, modelName, settle)).catch((err) => {
                if (!settled) {
                    settled = true;
                    reject(err);
                }
            });
        });
        results.generate.success = results.generate.success !== false;
    } catch (e) {
        const err = e instanceof Error ? e : new Error(String(e));
        results.generate = { success: false, error: err.message };
    }
    onProgress({ phase: 'generate', status: 'complete', result: results.generate });

    onProgress({ phase: 'suggestions', status: 'running' });
    results.suggestions = await runSuggestions(provider, apiKey, modelName);
    onProgress({ phase: 'suggestions', status: 'complete', result: results.suggestions });

    onProgress({ phase: 'templates', status: 'running' });
    results.templates = await runTemplates(provider, apiKey, modelName);
    onProgress({ phase: 'templates', status: 'complete', result: results.templates });

    onProgress({ phase: 'dupeFinder', status: 'running' });
    results.dupeFinder = await runDupes(provider, apiKey, modelName);
    onProgress({ phase: 'dupeFinder', status: 'complete', result: results.dupeFinder });

    results.totalTime = Math.round(performance.now() - startTotal);
    results.passCount = [results.generate, results.suggestions, results.templates, results.dupeFinder].filter(
        (r) => r?.success
    ).length;
    results.failCount = 4 - results.passCount;

    return results;
}
