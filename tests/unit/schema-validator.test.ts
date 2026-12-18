import { describe, it, expect } from 'vitest';
import { validate } from '../../js/schema-validator.js';

describe('schema-validator', () => {
    it('validates arrays of strings', () => {
        const schema = { type: 'ARRAY' as const, items: { type: 'STRING' as const } };
        expect(validate(['dragon', 'phoenix'], schema)).toEqual({ isValid: true, errors: [] });

        const invalid = validate(['dragon', 123], schema);
        expect(invalid.isValid).toBe(false);
        expect(invalid.errors[0]).toContain('root[1]');
    });

    it('validates arrays of objects with required fields', () => {
        const schema = {
            type: 'ARRAY' as const,
            items: {
                type: 'OBJECT' as const,
                properties: {
                    name: { type: 'STRING' as const },
                    instruction: { type: 'STRING' as const }
                },
                required: ['name', 'instruction']
            }
        };

        expect(validate([{ name: 'Robots', instruction: 'Sci-fi machines' }], schema).isValid).toBe(true);

        const missing = validate([{ name: 'Robots' }], schema);
        expect(missing.isValid).toBe(false);
        expect(missing.errors[0]).toContain('Missing required property "instruction"');
    });

    it('rejects null and primitive mismatches', () => {
        expect(validate(null, { type: 'OBJECT' }).isValid).toBe(false);
        expect(validate('true', { type: 'BOOLEAN' }).isValid).toBe(false);
        expect(validate('123', { type: 'NUMBER' }).isValid).toBe(false);
    });
});
