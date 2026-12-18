import { describe, it, expect } from 'vitest';
import YAML from 'yaml';
import { createDeepProxy, deepDiff, State } from '../../js/state.js';

describe('state core logic', () => {
    it('deepDiff identifies added, deleted, and modified paths', () => {
        const prev = { a: 1, b: { c: 2, gone: true }, arr: ['x'] };
        const next = { a: 1, b: { c: 3, d: 4 }, arr: ['x', 'y'] };
        const changes = deepDiff(prev, next);

        expect(changes).toContainEqual({ path: ['b', 'c'], type: 'modify', value: 3, oldValue: 2 });
        expect(changes).toContainEqual({ path: ['b', 'd'], type: 'add', value: 4 });
        expect(changes).toContainEqual({ path: ['b', 'gone'], type: 'remove', oldValue: true });
        expect(changes).toContainEqual({ path: ['arr'], type: 'modify', value: ['x', 'y'], oldValue: ['x'] });
    });

    it('createDeepProxy unwraps nested proxies on move and emits update events', () => {
        const events: Array<{ path: Array<string | symbol>; type: string }> = [];
        const raw: { wildcards: Record<string, any> } = {
            wildcards: {
                A: { wildcards: ['dragon'] },
                B: {}
            }
        };
        const proxy = createDeepProxy(raw, [], (path, _val, _target, type) => {
            events.push({ path, type });
        });

        proxy.wildcards.B.Moved = proxy.wildcards.A;
        delete proxy.wildcards.A;

        expect(raw.wildcards.B).toHaveProperty('Moved');
        expect(raw.wildcards.B.Moved.wildcards).toEqual(['dragon']);
        expect(events.some((e) => e.type === 'set' && e.path.map(String).join('.') === 'wildcards.B.Moved')).toBe(true);
        expect(events.some((e) => e.type === 'delete' && e.path.map(String).join('.') === 'wildcards.A')).toBe(true);
    });

    it('processYamlNode preserves YAML comment instructions and assigns _id', () => {
        const doc = YAML.parseDocument(
            [
                'Creatures: # instruction: Fantasy beasts',
                '  Dragons: # instruction: Winged legends',
                '    - red dragon',
                '    - ice wyrm'
            ].join('\n')
        );
        const processed = State.processYamlNode(doc.contents);

        expect(processed.Creatures.instruction).toBe('Fantasy beasts');
        expect(processed.Creatures.Dragons.instruction).toBe('Winged legends');
        expect(processed.Creatures.Dragons.wildcards).toEqual(['red dragon', 'ice wyrm']);
        expect(typeof processed.Creatures._id).toBe('string');
        expect(typeof processed.Creatures.Dragons._id).toBe('string');
    });

    it('applyHeuristicTag classifies common domains and buildPathMap maps leaf paths', () => {
        expect(State.applyHeuristicTag('CREATURES_and_BEINGS/Mythical')?.role).toBe('Subject');
        expect(State.applyHeuristicTag('LOCATIONS/Forest')?.role).toBe('Location');
        expect(State.applyHeuristicTag('STYLES/Cyberpunk')?.role).toBe('Style');

        const map = State.buildPathMap(['Creatures/Mythical', 'Items/Swords']);
        expect(map).toEqual({
            Mythical: 'Creatures/Mythical',
            Swords: 'Items/Swords'
        });
    });
});
