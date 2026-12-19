import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { showNotificationDialog } from '../../js/ui/dialogs.js';
import { formatGeminiModelPath, isValidHttpUrl, redactHeaders } from '../../js/api/providers.js';
import { constructJsonSchema, parseProviderResponse } from '../../js/api/response-parser.js';
import { Api } from '../../js/api.js';
import { State } from '../../js/state.js';
import { validate } from '../../js/schema-validator.js';
import { ImportExport } from '../../js/modules/import-export.js';
import { parseLocalDateBoundary } from '../../js/ui/logs.js';
import { DragDrop } from '../../js/modules/drag-drop.js';

describe('audit safeguards', () => {
    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it('index.html contains zero inline event handlers for strict script-src self CSP', () => {
        const html = fs.readFileSync(path.resolve(process.cwd(), 'index.html'), 'utf8');
        const inlineHandlers = html.match(/\son[a-z]+\s*=/gi) || [];
        expect(inlineHandlers).toEqual([]);
    });

    it('showNotificationDialog does not throw when invoked before UI.init() populates dialog elements', () => {
        expect(() => {
            showNotificationDialog(
                {
                    dialog: null as any,
                    dialogMessage: null as any,
                    dialogConfirmButtons: null as any,
                    dialogConfirm: null as any,
                    dialogCancel: null as any,
                    dialogClose: null as any
                },
                'Corrupted configuration detected.'
            );
        }).not.toThrow();
    });

    it('redactHeaders fully masks short tokens and preserves suffix only for longer keys', () => {
        const redacted = redactHeaders({
            Authorization: 'Bearer short',
            'x-goog-api-key': '12345678'
        });
        expect(redacted.Authorization).toBe('Bearer ****');
        expect(redacted['x-goog-api-key']).toBe('****');
    });

    it('isValidHttpUrl allows only http/https and formatGeminiModelPath normalizes model ids', () => {
        expect(isValidHttpUrl('https://api.example.com/v1')).toBe(true);
        expect(isValidHttpUrl('http://127.0.0.1:1234/v1')).toBe(true);
        expect(isValidHttpUrl('javascript:alert(1)')).toBe(false);
        expect(isValidHttpUrl('file:///etc/passwd')).toBe(false);
        expect(formatGeminiModelPath('models/gemini-2.5-flash')).toBe('gemini-2.5-flash');
        expect(formatGeminiModelPath('gemini-2.5/bad?x=1')).toBe('gemini-2.5%2Fbad%3Fx%3D1');
    });

    it('constructJsonSchema enforces additionalProperties: false on default strict schema', () => {
        const wrapped = constructJsonSchema({
            responseSchema: { type: 'ARRAY', items: { type: 'STRING' } }
        });
        expect(wrapped.strict).toBe(true);
        expect(wrapped.schema.additionalProperties).toBe(false);
    });

    it('parseProviderResponse strips unclosed markdown fences and picks array envelope fields safely', () => {
        const schema = { type: 'ARRAY' as const, items: { type: 'STRING' as const } };
        const result = {
            choices: [{ message: { content: '```json\n{"items": true, "wildcards": ["oak", "pine"]}' } }]
        };
        expect(parseProviderResponse(result, schema, 'openrouter')).toEqual(['oak', 'pine']);
    });

    it('State.processYamlNode blocks unsafe prototype keys and preserves colons inside instructions', () => {
        const doc = YAML.parseDocument(
            '__proto__:\n  - bad\nconstructor:\n  - bad\nThemes: # instruction: use style: cinematic\n  - noir\n'
        );
        const parsed = State.processYamlNode(doc.contents);
        expect(Object.prototype.hasOwnProperty.call(parsed, '__proto__')).toBe(false);
        expect(Object.prototype.hasOwnProperty.call(parsed, 'constructor')).toBe(false);
        expect(parsed.Themes.wildcards).toEqual(['noir']);
        expect(parsed.Themes.instruction).toBe('use style: cinematic');
    });

    it('State.getObjectByPath blocks prototype lookups', () => {
        State.state = {
            wildcards: { Themes: { wildcards: ['noir'] } },
            systemPrompt: '',
            suggestItemPrompt: '',
            pinnedCategories: [],
            availableModels: []
        };
        expect(State.getObjectByPath('__proto__')).toBeUndefined();
        expect(State.getObjectByPath('toString')).toBeUndefined();
        expect(State.getObjectByPath('Themes')?.wildcards).toEqual(['noir']);
    });

    it('validate rejects NaN, Infinity, and inherited required properties', () => {
        expect(validate(NaN, { type: 'NUMBER' }).isValid).toBe(false);
        expect(validate(Infinity, { type: 'NUMBER' }).isValid).toBe(false);
        expect(validate({}, { type: 'OBJECT', required: ['toString'] }).isValid).toBe(false);
        expect(validate(null, { type: 'ARRAY' }).errors[0]).toContain('null');
    });

    it('ImportExport._sanitizeZipSegment neutralizes traversal segments and separators', () => {
        expect(ImportExport._sanitizeZipSegment('../secret/file')).toBe('__secret_file');
        expect(ImportExport._sanitizeZipSegment('..')).toBe('_');
        expect(ImportExport._sanitizeZipSegment('   ')).toBe('untitled');
    });

    it('parseLocalDateBoundary builds local midnight and end-of-day timestamps', () => {
        const start = parseLocalDateBoundary('2026-05-10', false);
        const end = parseLocalDateBoundary('2026-05-10', true);
        expect(start).toBeDefined();
        expect(end).toBeDefined();
        expect(new Date(start!).getHours()).toBe(0);
        expect(new Date(end!).getHours()).toBe(23);
        expect(new Date(end!).getDate()).toBe(10);
        expect(parseLocalDateBoundary('invalid')).toBeUndefined();
    });

    it('Api._fetchWithRetry fails fast on TimeoutError without retrying', async () => {
        const timeoutErr = new DOMException('Timed out', 'TimeoutError');
        const fetchMock = vi.fn().mockRejectedValue(timeoutErr);
        vi.stubGlobal('fetch', fetchMock);

        await expect(Api._fetchWithRetry('https://example.com', { method: 'POST' }, null, 3)).rejects.toThrow('Timed out');
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('Api._fetchWithRetry aborts backoff wait immediately when signal is aborted', async () => {
        const controller = new AbortController();
        const fetchMock = vi.fn().mockResolvedValue({
            ok: false,
            status: 429,
            headers: new Headers({ 'Retry-After': '60' }),
            clone: () => ({ text: async () => 'rate limited' }),
            text: async () => 'rate limited'
        });
        vi.stubGlobal('fetch', fetchMock);

        const promise = Api._fetchWithRetry(
            'https://example.com',
            { method: 'POST', signal: controller.signal },
            null,
            3
        );
        setTimeout(() => controller.abort(new Error('Cancelled')), 10);
        const started = Date.now();
        await expect(promise).rejects.toThrow('Cancelled');
        expect(Date.now() - started).toBeLessThan(1000);
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('DragDrop.moveItem ignores self-drops without deleting data or saving undo history', () => {
        State._rawData.wildcards = { Alpha: { instruction: '', wildcards: ['one'] } };
        State.state = State._rawData;
        State.history = [];
        State.historyIndex = -1;

        DragDrop.moveItem('Alpha', 'Alpha', 'inside');
        expect(State.state.wildcards.Alpha.wildcards).toEqual(['one']);
        expect(State.history).toHaveLength(0);
    });
});
