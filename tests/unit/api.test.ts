import { describe, it, expect } from 'vitest';
import { redactHeaders } from '../../js/api/providers.js';
import {
    extractPartialJson,
    constructJsonSchema,
    parseProviderResponse,
    getClassifiedError
} from '../../js/api/response-parser.js';

describe('api response-parser & providers', () => {
    it('redacts Authorization and x-goog-api-key headers case-insensitively', () => {
        const redacted = redactHeaders({
            Authorization: 'Bearer sk-or-v1-secret9876',
            'X-Goog-Api-Key': 'AIzaSySecret1234',
            'Content-Type': 'application/json'
        });
        expect(redacted.Authorization).toBe('Bearer ****9876');
        expect(redacted['X-Goog-Api-Key']).toBe('****1234');
        expect(redacted['Content-Type']).toBe('application/json');
    });

    it('extractPartialJson recovers truncated JSON arrays and dangling commas', () => {
        expect(extractPartialJson('["dragon", "griffin", "phoe')).toEqual(['dragon', 'griffin', 'phoe']);
        expect(extractPartialJson('["alpha", "beta",')).toEqual(['alpha', 'beta']);
        expect(extractPartialJson('')).toBeNull();
    });

    it('constructJsonSchema converts Google ARRAY schemas to strict OpenAI object wrappers', () => {
        const strArray = constructJsonSchema({
            responseSchema: { type: 'ARRAY', items: { type: 'STRING' } }
        });
        expect(strArray.strict).toBe(true);
        expect((strArray.schema.properties as any).items.type).toBe('array');

        const objArray = constructJsonSchema({
            responseSchema: {
                type: 'ARRAY',
                items: {
                    type: 'OBJECT',
                    properties: {
                        name: { type: 'STRING', description: 'Category name' }
                    },
                    required: ['name']
                }
            }
        });
        const itemSchema = (objArray.schema.properties as any).items.items;
        expect(itemSchema.properties.name.type).toBe('string');
        expect(itemSchema.required).toEqual(['name']);
    });

    it('parseProviderResponse unwraps { items: [...] } envelopes before ARRAY schema validation', () => {
        const schema = { type: 'ARRAY' as const, items: { type: 'STRING' as const } };
        const result = {
            choices: [{ message: { content: '```json\n{"items":["sword","shield"]}\n```' } }]
        };
        expect(parseProviderResponse(result, schema, 'custom')).toEqual(['sword', 'shield']);

        const geminiResult = {
            candidates: [{ content: { parts: [{ text: '["elf","dwarf"]' }] } }]
        };
        expect(parseProviderResponse(geminiResult, schema, 'gemini')).toEqual(['elf', 'dwarf']);
    });

    it('getClassifiedError classifies HTTP status codes cleanly', () => {
        expect(getClassifiedError(401, '{"error":{"message":"bad key"}}').message).toContain('Authentication Error');
        expect(getClassifiedError(429, 'slow down').message).toContain('Rate Limit Exceeded');
        expect(getClassifiedError(503, 'overloaded').message).toContain('Service Unavailable');
    });
});
