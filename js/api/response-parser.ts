import { validate, type SchemaDefinition } from '../schema-validator.js';

export interface PromptPart {
    text: string;
    cache?: boolean;
}

export type GlobalPrompt = string | PromptPart[];

export interface GenerationConfig {
    responseMimeType?: string;
    responseSchema?: SchemaDefinition;
    temperature?: number;
    maxOutputTokens?: number;
    topP?: number;
    topK?: number;
    [key: string]: unknown;
}

export interface JsonSchemaWrapper {
    name: string;
    strict: boolean;
    schema: Record<string, unknown>;
}

export interface ProviderResponseEnvelope {
    candidates?: Array<{
        content?: {
            parts?: Array<{ text?: string }>;
        };
    }>;
    choices?: Array<{
        message?: {
            content?: string;
            reasoning?: string;
            reasoning_content?: string;
        };
        delta?: {
            content?: string;
        };
    }>;
    usage?: Record<string, unknown>;
    text?: string;
    [key: string]: unknown;
}

/**
 * Gracefully recovers valid JSON from a truncated/malformed LLM response string.
 */
export function extractPartialJson(str: string): unknown {
    const fixedStr = String(str || '').trim();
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

    attemptStr = attemptStr.replace(/,\s*$/, '');
    attemptStr += closeChars;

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
                let nextCharIdx = i + 1;
                while (nextCharIdx < attemptStr.length && /\s/.test(attemptStr[nextCharIdx])) {
                    nextCharIdx++;
                }
                if (nextCharIdx < attemptStr.length && (attemptStr[nextCharIdx] === ']' || attemptStr[nextCharIdx] === '}')) {
                    // Skip dangling comma before closing delimiter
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
    } catch {
        return null;
    }
}

/**
 * Constructs an OpenAI/LMStudio-compatible JSON Schema wrapper from internal generationConfig.
 */
export function constructJsonSchema(generationConfig?: GenerationConfig): JsonSchemaWrapper {
    const defaultSchema: Record<string, unknown> = {
        type: 'object',
        properties: {
            items: {
                type: 'array',
                items: { type: 'string' }
            }
        },
        required: ['items'],
        additionalProperties: false
    };

    if (!generationConfig || !generationConfig.responseSchema) {
        return {
            name: 'wildcard_response',
            strict: true,
            schema: defaultSchema
        };
    }

    const internalSchema = generationConfig.responseSchema;
    let finalSchema: Record<string, unknown> = defaultSchema;

    if (internalSchema.type === 'ARRAY' && internalSchema.items && internalSchema.items.type === 'STRING') {
        finalSchema = defaultSchema;
    } else if (internalSchema.type === 'ARRAY' && internalSchema.items && internalSchema.items.type === 'OBJECT') {
        const itemProps: Record<string, { type: string; description?: string }> = {};
        const requiredProps: string[] = [];

        if (internalSchema.items.properties) {
            for (const [key, prop] of Object.entries(internalSchema.items.properties)) {
                itemProps[key] = {
                    type: (prop.type || 'string').toLowerCase(),
                    description: prop.description
                };
            }
        }
        if (internalSchema.items.required) {
            requiredProps.push(...internalSchema.items.required);
        }

        finalSchema = {
            type: 'object',
            properties: {
                items: {
                    type: 'array',
                    items: {
                        type: 'object',
                        properties: itemProps,
                        required: requiredProps,
                        additionalProperties: false
                    }
                }
            },
            required: ['items'],
            additionalProperties: false
        };
    }

    return {
        name: 'wildcard_response',
        strict: true,
        schema: finalSchema
    };
}

/**
 * Extracts raw text content from a provider response object.
 */
export function extractRawContent(result: ProviderResponseEnvelope | null | undefined, provider: string): string {
    if (provider === 'gemini') {
        return result?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    }
    return result?.choices?.[0]?.message?.content || '';
}

/**
 * Parses and schema-validates an LLM provider response.
 */
export function parseProviderResponse(
    result: ProviderResponseEnvelope | null | undefined,
    schema: SchemaDefinition | undefined,
    endpoint: string,
    partialExtractor: (str: string) => unknown = extractPartialJson
): unknown {
    let contentStr = '';
    let content: unknown;

    try {
        if (endpoint === 'gemini') {
            contentStr = result?.candidates?.[0]?.content?.parts?.[0]?.text || '';
        } else if (endpoint === 'openrouter' || endpoint === 'custom' || endpoint === 'groq') {
            contentStr = result?.choices?.[0]?.message?.content?.trim() || '';
            const match = /```(?:json)?\s*([\s\S]*?)\s*```/.exec(contentStr);
            if (match) {
                contentStr = match[1];
            } else if (/^```(?:json)?\s*/i.test(contentStr)) {
                contentStr = contentStr.replace(/^```(?:json)?\s*/i, '');
            }
        }

        if (!contentStr) {
            throw new Error('Empty response content');
        }

        try {
            content = JSON.parse(contentStr);
        } catch (jsonErr) {
            content = partialExtractor(contentStr);
            if (!content) {
                throw jsonErr;
            }
            console.warn('Successfully extracted partial JSON data from a malformed response.');
        }

        // Unwrap common object envelopes (e.g., OpenAI/LMStudio json_schema `{ items: [...] }`) before validating array schemas
        if (schema?.type === 'ARRAY' && content && typeof content === 'object' && !Array.isArray(content)) {
            const record = content as Record<string, unknown>;
            const unwrapped = [record.items, record.wildcards, record.categories].find(Array.isArray);
            if (unwrapped) {
                content = unwrapped;
            }
        }

        if (content && schema) {
            const { isValid, errors } = validate(content, schema);
            if (!isValid) {
                console.error('Schema validation failed:', errors);
                throw new Error(`The AI returned data in an unexpected format. Details: ${errors.join(', ')}`);
            }
        }

        if (Array.isArray(content)) return content;
        if (typeof content === 'object' && content !== null) {
            const record = content as Record<string, unknown>;
            return record.wildcards || record.categories || record.items || content;
        }
        return [];
    } catch (e) {
        const err = e instanceof Error ? e : new Error(String(e));
        console.error('Failed to parse AI response:', {
            endpoint,
            error: err.message,
            stack: err.stack,
            contentStr,
            fullResult: result
        });
        throw new Error(`The AI returned a malformed response. Error: ${err.message}`, { cause: e });
    }
}

/**
 * Parses benchmark/test responses based on provider format.
 */
export function parseTestResponse(
    provider: string,
    result: ProviderResponseEnvelope | null | undefined,
    schema?: SchemaDefinition
): unknown[] {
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
            throw new Error('Empty test response content');
        }

        let parsed: unknown = JSON.parse(contentStr);

        if (schema?.type === 'ARRAY' && parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            const record = parsed as Record<string, unknown>;
            const unwrapped = [record.items, record.wildcards, record.categories].find(Array.isArray);
            if (unwrapped) {
                parsed = unwrapped;
            }
        }

        if (parsed && schema) {
            const { isValid, errors } = validate(parsed, schema);
            if (!isValid) {
                console.error('Test response schema validation failed:', errors);
                return [];
            }
        }

        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            const record = parsed as Record<string, unknown>;
            if (Array.isArray(record.items)) return record.items;
        }
        return Array.isArray(parsed) ? parsed : [];
    } catch (e) {
        const err = e instanceof Error ? e : new Error(String(e));
        console.error('Failed to parse AI test response:', {
            provider,
            error: err.message,
            stack: err.stack,
            contentStr,
            fullResult: result
        });
        return [];
    }
}

/**
 * Classifies HTTP error status codes into actionable Error instances.
 */
export function getClassifiedError(status: number, text: string): Error {
    let details: string;
    try {
        const json = JSON.parse(text) as { error?: { message?: string }; message?: string };
        details = json.error?.message || json.message || text;
    } catch {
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
