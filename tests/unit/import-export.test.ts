import { describe, it, expect } from 'vitest';
import YAML from 'yaml';
import { ImportExport } from '../../js/modules/import-export.js';

describe('import-export logic', () => {
    it('quotes special YAML scalars and round-trips through YAML.parseDocument without _id leakage', () => {
        expect(ImportExport._formatYamlScalar('simple')).toBe('simple');
        expect(ImportExport._formatYamlScalar('true')).toBe('"true"');
        expect(ImportExport._formatYamlScalar('a: b')).toBe('"a: b"');

        const data = {
            Creatures: {
                _id: 'internal-123',
                instruction: 'Mythical beings',
                Dragons: {
                    _id: 'internal-456',
                    instruction: 'Fire breathers',
                    wildcards: ['red dragon', 'true', 'ice: wyrm']
                }
            }
        };

        const yamlText = ImportExport._buildExportYaml(data);
        expect(yamlText).not.toContain('_id');
        expect(yamlText).toContain('# instruction: Mythical beings');
        expect(yamlText).toContain('# instruction: Fire breathers');

        const parsed = YAML.parseDocument(yamlText).toJS();
        expect(parsed.Creatures.Dragons).toEqual(['red dragon', 'true', 'ice: wyrm']);
    });

    it('_deepMerge merges nested objects and blocks prototype pollution keys', () => {
        const target: Record<string, any> = { A: { wildcards: ['one'] } };
        const source = JSON.parse('{"__proto__":{"polluted":true},"A":{"wildcards":["one","two"]},"B":{"wildcards":["three"]}}');

        ImportExport._deepMerge(target, source);

        expect(({} as Record<string, unknown>).polluted).toBeUndefined();
        expect(target.A.wildcards).toEqual(['one', 'two']);
        expect(target.B.wildcards).toEqual(['three']);
    });

    it('_validateImportSchema accepts valid hierarchies and throws on invalid root or primitive categories', () => {
        expect(() => ImportExport._validateImportSchema({ Cat: { List: ['a', 'b'] } })).not.toThrow();
        expect(() => ImportExport._validateImportSchema(['not', 'an', 'object'])).toThrow();
        expect(() => ImportExport._validateImportSchema(null)).toThrow();
    });
});
