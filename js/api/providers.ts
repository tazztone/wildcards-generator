import { Config } from '../config.js';
import {
    constructJsonSchema,
    type GenerationConfig,
    type GlobalPrompt,
    type JsonSchemaWrapper
} from './response-parser.js';

export interface MultipartContentPart {
    type: 'text';
    text: string;
    cache_control?: {
        type: 'ephemeral';
        ttl?: string;
    };
}

export interface PreparedRequest {
    url: string;
    payload: Record<string, unknown>;
    headers: Record<string, string>;
}

export interface FetchRetrySuccess {
    ok: true;
    res: Response;
    logId: string | null;
}

export interface FetchRetryFailure {
    ok: false;
    res: Response;
    logId: string | null;
    status: number;
    text: string;
}

export type FetchRetryResult = FetchRetrySuccess | FetchRetryFailure;

export interface LogHook {
    logRequest(url: string, payload: unknown, headers: Record<string, string>): string;
    logResponse(id: string, response: unknown, error?: string | null): void;
}

export type FetchWithRetryFn = (
    url: string,
    options: RequestInit,
    payload?: unknown,
    maxRetries?: number,
    attempt?: number,
    logHook?: LogHook | null
) => Promise<FetchRetryResult>;

export type ConnectionUiCallback = (message: string, type: 'info' | 'success' | 'error') => void;

function readInputValue(id: string): string {
    if (typeof document === 'undefined') return '';
    const el = document.getElementById(id) as HTMLInputElement | HTMLSelectElement | null;
    return el?.value?.trim() || '';
}

/**
 * Validates that a URL uses http: or https: and parses cleanly.
 */
export function isValidHttpUrl(rawUrl: string): boolean {
    try {
        const parsed = new URL(rawUrl.trim());
        return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch {
        return false;
    }
}

/**
 * Strips an optional leading "models/" prefix and URL-encodes the Gemini model ID.
 */
export function formatGeminiModelPath(model: string): string {
    return encodeURIComponent(String(model || '').trim().replace(/^models\//i, ''));
}

/**
 * Redacts Authorization and x-goog-api-key headers before logging or returning debug metadata.
 */
export function redactHeaders(headers: Record<string, string> = {}): Record<string, string> {
    const sanitized: Record<string, string> = { ...headers };
    for (const key of Object.keys(sanitized)) {
        const lower = key.toLowerCase();
        if (lower === 'authorization' && typeof sanitized[key] === 'string') {
            const rawToken = sanitized[key].replace(/^Bearer\s+/i, '');
            const suffix = rawToken.length > 8 ? rawToken.slice(-4) : '';
            sanitized[key] = `Bearer ****${suffix}`;
        } else if (lower === 'x-goog-api-key' && typeof sanitized[key] === 'string') {
            const rawToken = sanitized[key];
            const suffix = rawToken.length > 8 ? rawToken.slice(-4) : '';
            sanitized[key] = `****${suffix}`;
        }
    }
    return sanitized;
}

/**
 * Constructs multipart content blocks for OpenRouter prompt caching.
 */
export function constructMultipartContent(
    globalPrompt: GlobalPrompt,
    userPrompt: string,
    model: string
): MultipartContentPart[] {
    const useCaching = Config.ENABLE_PROMPT_CACHING && Config.API_ENDPOINT === 'openrouter';
    const isAnthropic = model.includes('claude');
    const content: MultipartContentPart[] = [];

    if (Array.isArray(globalPrompt)) {
        globalPrompt.forEach((part) => {
            const item: MultipartContentPart = { type: 'text', text: part.text };
            if (useCaching && part.cache) {
                item.cache_control = { type: 'ephemeral' };
                if (isAnthropic && Config.CACHE_TTL) {
                    item.cache_control.ttl = Config.CACHE_TTL;
                }
            }
            content.push(item);
        });
    } else {
        const item: MultipartContentPart = { type: 'text', text: globalPrompt };
        if (useCaching) {
            item.cache_control = { type: 'ephemeral' };
        }
        content.push(item);
    }

    content.push({ type: 'text', text: userPrompt });
    return content;
}

/**
 * Builds provider-specific request URL, headers, and payload.
 */
export function prepareProviderRequest(
    globalPrompt: GlobalPrompt,
    userPrompt: string,
    generationConfig: GenerationConfig = {},
    helpers: {
        constructMultipartContent?: typeof constructMultipartContent;
        constructJsonSchema?: (cfg?: GenerationConfig) => JsonSchemaWrapper;
    } = {}
): PreparedRequest {
    const multipartBuilder = helpers.constructMultipartContent || constructMultipartContent;
    const schemaBuilder = helpers.constructJsonSchema || constructJsonSchema;

    const endpoint = readInputValue('api-endpoint') || Config.API_ENDPOINT || 'openrouter';
    let apiKey: string;
    let url: string;
    let payload: Record<string, unknown>;
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };

    const getKey = (id: string, configKey: string): string => readInputValue(id) || String(Config[configKey] || '');
    const getVal = (id: string, configKey: string): string => readInputValue(id) || String(Config[configKey] || '');

    const temp = Config.MODEL_TEMPERATURE;
    const maxTokens = Config.MODEL_MAX_TOKENS;
    const topP = Config.MODEL_TOP_P;
    const topK = Config.MODEL_TOP_K ?? 0;

    if (endpoint === 'gemini') {
        apiKey = getKey('gemini-api-key', 'GEMINI_API_KEY');
        const model = getVal('gemini-model-name', 'MODEL_NAME_GEMINI') || 'gemini-2.5-flash';
        if (!apiKey) throw new Error('Gemini API key is not provided.');
        url = `https://generativelanguage.googleapis.com/v1beta/models/${formatGeminiModelPath(model)}:generateContent`;
        headers['x-goog-api-key'] = apiKey;

        const geminiGenConfig: GenerationConfig = { ...generationConfig };
        if (temp !== undefined && temp !== 0.7) geminiGenConfig.temperature = temp;
        if (maxTokens && maxTokens !== 1000) geminiGenConfig.maxOutputTokens = maxTokens;
        if (topP !== undefined && topP !== 1.0) geminiGenConfig.topP = topP;
        if (topK > 0) geminiGenConfig.topK = topK;

        const globalPromptText = Array.isArray(globalPrompt)
            ? globalPrompt.map((p) => p.text).join('\n\n')
            : String(globalPrompt ?? '');

        payload = {
            contents: [
                { role: 'user', parts: [{ text: globalPromptText }] },
                { role: 'model', parts: [{ text: 'Understood.' }] },
                { role: 'user', parts: [{ text: userPrompt }] }
            ],
            generationConfig: geminiGenConfig
        };
    } else if (endpoint === 'openrouter' || endpoint === 'groq' || endpoint === 'custom') {
        const isCustom = endpoint === 'custom';
        const isGroq = endpoint === 'groq';

        if (isCustom) {
            apiKey = getKey('custom-api-key', 'CUSTOM_API_KEY');
        } else if (isGroq) {
            apiKey = getKey('groq-api-key', 'GROQ_API_KEY');
        } else {
            apiKey = getKey('openrouter-api-key', 'OPENROUTER_API_KEY');
        }

        const model =
            getVal(
                isCustom ? 'custom-model-name' : isGroq ? 'groq-model-name' : 'openrouter-model-name',
                isCustom ? 'MODEL_NAME_CUSTOM' : isGroq ? 'MODEL_NAME_GROQ' : 'MODEL_NAME_OPENROUTER'
            ) || (isCustom ? '' : isGroq ? 'llama-3.3-70b-versatile' : '');

        if (!isCustom && !apiKey) throw new Error(`${isGroq ? 'Groq' : 'OpenRouter'} API key is not provided.`);

        if (isCustom) {
            const customUrl = getVal('custom-api-url', 'API_URL_CUSTOM');
            if (!customUrl) throw new Error('Custom API URL is not provided.');
            if (!isValidHttpUrl(customUrl)) throw new Error('Custom API URL must use http:// or https://.');
            url = `${customUrl.replace(/\/$/, '')}/chat/completions`;
        } else if (isGroq) {
            url = 'https://api.groq.com/openai/v1/chat/completions';
        } else {
            url = 'https://openrouter.ai/api/v1/chat/completions';
        }

        if (apiKey) headers['Authorization'] = `Bearer ${apiKey}`;

        let messages: Array<{ role: string; content: string | MultipartContentPart[] }>;
        if (Config.ENABLE_PROMPT_CACHING && endpoint === 'openrouter') {
            const content = multipartBuilder(globalPrompt, userPrompt, model);
            messages = [{ role: 'user', content }];
        } else {
            messages = [
                {
                    role: 'user',
                    content: Array.isArray(globalPrompt)
                        ? globalPrompt.map((p) => p.text).join('\n\n') + '\n\n' + userPrompt
                        : `${globalPrompt}\n\n${userPrompt}`
                }
            ];
        }

        payload = { model, messages };

        if (temp !== undefined && temp !== 0.7) payload.temperature = temp;
        if (maxTokens && maxTokens !== 1000) payload.max_tokens = maxTokens;
        if (topP !== undefined && topP !== 1.0) payload.top_p = topP;

        if (topK > 0) payload.top_k = topK;
        if (Config.MODEL_FREQUENCY_PENALTY !== undefined && Config.MODEL_FREQUENCY_PENALTY !== 0) {
            payload.frequency_penalty = Config.MODEL_FREQUENCY_PENALTY;
        }
        if (Config.MODEL_PRESENCE_PENALTY !== undefined && Config.MODEL_PRESENCE_PENALTY !== 0) {
            payload.presence_penalty = Config.MODEL_PRESENCE_PENALTY;
        }
        if (Config.MODEL_REPETITION_PENALTY !== undefined && Config.MODEL_REPETITION_PENALTY !== 1) {
            payload.repetition_penalty = Config.MODEL_REPETITION_PENALTY;
        }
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

        if (isCustom) {
            const schema = schemaBuilder(generationConfig);
            payload.response_format = { type: 'json_schema', json_schema: schema };
        } else {
            payload.response_format = { type: 'json_object' };
        }
    } else {
        throw new Error('Invalid API endpoint.');
    }

    return { url, payload, headers };
}

/**
 * Verifies API connectivity and returns available models for the selected provider.
 */
export async function testProviderConnection(
    provider: string,
    uiCallback: ConnectionUiCallback | null | undefined,
    explicitKey: string | null | undefined,
    fetchWithRetry: FetchWithRetryFn
): Promise<unknown[]> {
    if (uiCallback) uiCallback(`Testing connection to ${provider}...`, 'info');

    try {
        let url = '';
        const requestOptions: RequestInit & { headers: Record<string, string> } = {
            method: 'GET',
            headers: {},
            signal: AbortSignal.timeout(30000)
        };

        const getKey = (id: string): string => explicitKey || readInputValue(id);

        if (provider === 'gemini') {
            const apiKey = getKey('gemini-api-key');
            if (!apiKey) throw new Error('Gemini API key not provided.');
            url = 'https://generativelanguage.googleapis.com/v1beta/models';
            requestOptions.headers['x-goog-api-key'] = apiKey;
        } else if (provider === 'openrouter') {
            const apiKey = getKey('openrouter-api-key');
            if (!apiKey) throw new Error('OpenRouter API key not provided.');

            const authUrl = 'https://openrouter.ai/api/v1/auth/key';
            const authOptions: RequestInit = {
                method: 'GET',
                headers: { Authorization: `Bearer ${apiKey}` },
                signal: AbortSignal.timeout(30000)
            };
            const authResult = await fetchWithRetry(authUrl, authOptions, null, 3, 0, null);

            if (!authResult.ok && authResult.status === 401) {
                throw new Error('Invalid OpenRouter API Key.');
            } else if (!authResult.ok) {
                const text = authResult.text || 'Could not retrieve error details.';
                throw new Error(`OpenRouter Auth Check Failed: ${authResult.status} - ${text}`);
            }

            url = 'https://openrouter.ai/api/v1/models';
            requestOptions.headers['Authorization'] = `Bearer ${apiKey}`;
        } else if (provider === 'groq') {
            const apiKey = getKey('groq-api-key');
            if (!apiKey) throw new Error('Groq API key not provided.');
            url = 'https://api.groq.com/openai/v1/models';
            requestOptions.headers['Authorization'] = `Bearer ${apiKey}`;
        } else if (provider === 'custom') {
            const customUrl = readInputValue('custom-api-url');
            if (!customUrl) throw new Error('Custom API URL is not provided.');
            if (!isValidHttpUrl(customUrl)) throw new Error('Custom API URL must use http:// or https://.');
            url = `${customUrl.replace(/\/$/, '')}/models`;
            const apiKey = getKey('custom-api-key');
            if (apiKey) {
                requestOptions.headers['Authorization'] = `Bearer ${apiKey}`;
            }
        }

        if (!url) throw new Error('Could not determine URL for testing.');

        const fetchResult = await fetchWithRetry(url, requestOptions, null, 3, 0, null);
        if (!fetchResult.ok) {
            const errorText = fetchResult.text || 'Could not retrieve error details.';
            throw new Error(`Request failed: ${fetchResult.status}. Response: ${errorText}`);
        }
        const data = (await fetchResult.res.json()) as { models?: unknown[]; data?: unknown[] } | unknown[];

        let successMessage = '';
        let models: unknown[] = [];

        if (provider === 'gemini') {
            const geminiData = data as { models?: unknown[] };
            if (!geminiData.models) throw new Error('Invalid response from Gemini API.');
            successMessage = `Gemini connection successful! Found ${geminiData.models.length} models.`;
            models = geminiData.models;
        } else if (provider === 'openrouter') {
            const list = Array.isArray(data) ? data : (data as { data?: unknown[] }).data || [];
            successMessage = `OpenRouter key verified! Found ${list.length} models.`;
            models = list;
        } else if (provider === 'groq') {
            const list = Array.isArray(data) ? data : (data as { data?: unknown[] }).data || [];
            successMessage = `Groq connection successful! Found ${list.length} models.`;
            models = list;
        } else if (provider === 'custom') {
            const list = Array.isArray(data) ? data : (data as { data?: unknown[] }).data || [];
            successMessage = `Custom API connection successful! Found ${list.length} models.`;
            models = list;
        }

        if (uiCallback) uiCallback(successMessage, 'success');
        return models;
    } catch (error) {
        const err = error instanceof Error ? error : new Error(String(error));
        console.error('Connection Test Error:', err);
        let message = `Connection failed: ${err.message}`;
        if (err instanceof TypeError && err.message === 'Failed to fetch') {
            message += '\n\nThis is likely a Cross-Origin Resource Sharing (CORS) issue.';
        }
        if (uiCallback) uiCallback(message, 'error');
        throw err;
    }
}
