import { State } from './state.js';

export interface TemplatePattern {
    id: string;
    pattern: string;
    requiredRoles: string[];
    optionalRoles: string[];
    weight: number;
    phrases: Record<string, string[]>;
    combos?: Record<string, string[]>;
    isFallback?: boolean;
}

export interface TemplateGenerateOptions {
    filterPaths?: string[];
}

type RoleIndex = Record<string, Array<{ nodeId: string; path: string; type: string }>>;

const TEMPLATE_PATTERNS: TemplatePattern[] = [
    {
        id: 'subject_basic',
        pattern: '{Subject}',
        requiredRoles: ['Subject'],
        optionalRoles: [],
        weight: 5,
        phrases: {}
    },
    {
        id: 'subject_style',
        pattern: '{Subject}, {Style:phrase}',
        requiredRoles: ['Subject'],
        optionalRoles: ['Style'],
        weight: 15,
        phrases: {
            Style: ['{Style} style', 'in the style of {Style}', '{Style} aesthetic']
        }
    },
    {
        id: 'subject_location',
        pattern: '{Subject} {Location:phrase}',
        requiredRoles: ['Subject'],
        optionalRoles: ['Location'],
        weight: 20,
        phrases: {
            Location: ['in {Location}', 'at {Location}', 'surrounded by {Location}']
        }
    },
    {
        id: 'subject_location_style',
        pattern: '{Subject} {Location:phrase}, {Style:phrase}',
        requiredRoles: ['Subject'],
        optionalRoles: ['Location', 'Style'],
        weight: 25,
        phrases: {
            Location: ['in {Location}', 'standing in {Location}', 'inside {Location}'],
            Style: ['{Style} style', 'rendered in {Style}', '{Style}']
        }
    },
    {
        id: 'subject_modifier',
        pattern: '{Modifier} {Subject}',
        requiredRoles: ['Subject'],
        optionalRoles: ['Modifier'],
        weight: 15,
        phrases: {}
    },
    {
        id: 'subject_wearable',
        pattern: '{Subject} wearing {Wearable}',
        requiredRoles: ['Subject'],
        optionalRoles: ['Wearable'],
        weight: 12,
        phrases: {},
        combos: { 'Subject:Person': ['Wearable'] }
    },
    {
        id: 'subject_action',
        pattern: '{Subject} {Action:phrase}',
        requiredRoles: ['Subject'],
        optionalRoles: ['Action'],
        weight: 10,
        phrases: {
            Action: ['{Action}', 'in a {Action} pose', 'with {Action} expression']
        }
    },
    {
        id: 'subject_object',
        pattern: '{Subject} with {Object}',
        requiredRoles: ['Subject'],
        optionalRoles: ['Object'],
        weight: 10,
        phrases: {}
    },
    {
        id: 'full_scene',
        pattern: '{Modifier} {Subject} {Location:phrase}, {Style:phrase}',
        requiredRoles: ['Subject'],
        optionalRoles: ['Modifier', 'Location', 'Style'],
        weight: 20,
        phrases: {
            Location: ['in {Location}', 'within {Location}'],
            Style: ['{Style} style', 'inspired by {Style}']
        }
    },
    {
        id: 'action_scene',
        pattern: '{Subject} {Action:phrase} {Location:phrase}',
        requiredRoles: ['Subject'],
        optionalRoles: ['Action', 'Location'],
        weight: 12,
        phrases: {
            Action: ['{Action}', 'performing {Action}'],
            Location: ['in {Location}', 'at {Location}']
        }
    },
    {
        id: 'styled_portrait',
        pattern: '{Subject} wearing {Wearable}, {Modifier} lighting, {Style:phrase}',
        requiredRoles: ['Subject'],
        optionalRoles: ['Wearable', 'Modifier', 'Style'],
        weight: 15,
        phrases: {
            Style: ['{Style}', '{Style} aesthetic']
        },
        combos: { 'Subject:Person': ['Wearable'] }
    },
    {
        id: 'object_scene',
        pattern: '{Object} {Location:phrase}',
        requiredRoles: ['Object'],
        optionalRoles: ['Location'],
        weight: 8,
        phrases: {
            Location: ['in {Location}', 'placed in {Location}', 'floating in {Location}']
        }
    },
    {
        id: 'location_mood',
        pattern: '{Modifier} {Location}',
        requiredRoles: ['Location'],
        optionalRoles: ['Modifier'],
        weight: 8,
        phrases: {}
    },
    {
        id: 'minimal_subject',
        pattern: '{Subject}',
        requiredRoles: ['Subject'],
        optionalRoles: [],
        weight: 2,
        phrases: {},
        isFallback: true
    },
    {
        id: 'minimal_location',
        pattern: '{Location}',
        requiredRoles: ['Location'],
        optionalRoles: [],
        weight: 2,
        phrases: {},
        isFallback: true
    }
];

export const TemplateEngine = {
    generate(
        count: number,
        mode: 'strict' | 'wildcard' | 'hybrid' = 'wildcard',
        options: TemplateGenerateOptions = {}
    ): string[] {
        const roleIndex = State.buildRoleIndex();

        if (options.filterPaths?.length) {
            const allowedPaths = new Set(options.filterPaths);
            for (const role of Object.keys(roleIndex)) {
                roleIndex[role] = roleIndex[role].filter(c => allowedPaths.has(c.path));
            }
        }

        const availableRoles = Object.keys(roleIndex).filter(role => roleIndex[role].length > 0);
        if (availableRoles.length === 0) {
            console.warn('No tagged categories available. Run "Analyze Categories" first.');
            return [];
        }

        const usableTemplates = TEMPLATE_PATTERNS.filter(t =>
            t.requiredRoles.every(role => availableRoles.includes(role))
        );
        if (usableTemplates.length === 0) {
            console.warn('No usable templates for available roles:', availableRoles);
            return [];
        }

        const results: string[] = [];
        const seen = new Set<string>();

        for (let i = 0; i < count * 3 && results.length < count; i++) {
            const template = this._selectWeightedTemplate(usableTemplates, roleIndex);
            const filled = this._fillTemplate(template, roleIndex, mode);
            if (filled && !seen.has(filled)) {
                seen.add(filled);
                results.push(filled);
            }
        }

        return results;
    },

    _selectWeightedTemplate(templates: TemplatePattern[], roleIndex: RoleIndex): TemplatePattern {
        const weights = templates.map(t => {
            const filledOptional = t.optionalRoles.filter(role => roleIndex[role]?.length > 0).length;
            return t.weight * (1 + filledOptional * 0.2);
        });

        const totalWeight = weights.reduce((sum, w) => sum + w, 0);
        let random = Math.random() * totalWeight;

        for (let i = 0; i < templates.length; i++) {
            random -= weights[i];
            if (random <= 0) return templates[i];
        }
        return templates[0];
    },

    _fillTemplate(template: TemplatePattern, roleIndex: RoleIndex, mode: string): string | null {
        let result = template.pattern;
        const placeholders = result.match(/\{(\w+)(?::phrase)?\}/g) || [];
        const placeholderRegex = /\{(\w+)(:phrase)?\}/;

        for (const placeholder of placeholders) {
            const match = placeholder.match(placeholderRegex);
            if (!match) continue;

            const role = match[1];
            const usePhrase = match[2] === ':phrase';
            const categories = roleIndex[role];

            if (!categories || categories.length === 0) {
                result = result.replace(placeholder, '').replace(/\s+/g, ' ').trim();
                continue;
            }

            const selected = categories[Math.floor(Math.random() * categories.length)];
            let replacement = mode === 'strict'
                ? (selected.path.split('/').pop() || selected.path).replace(/_/g, ' ')
                : `~~${selected.path}~~`;

            if (usePhrase && template.phrases[role]) {
                const phrases = template.phrases[role];
                const phrase = phrases[Math.floor(Math.random() * phrases.length)];
                replacement = phrase.replace(`{${role}}`, () => replacement);
            }

            result = result.replace(placeholder, () => replacement);
        }

        result = result
            .replace(/,\s*,/g, ',')
            .replace(/^\s*,|,\s*$/g, '')
            .replace(/\s+/g, ' ')
            .trim();

        return result || null;
    },

    getPatterns(): Array<{ id: string; pattern: string; requiredRoles: string[]; weight: number }> {
        return TEMPLATE_PATTERNS.map(t => ({
            id: t.id,
            pattern: t.pattern,
            requiredRoles: t.requiredRoles,
            weight: t.weight
        }));
    },

    checkReadiness(): { canGenerate: boolean; missingRoles: string[]; availableRoles: string[] } {
        const roleIndex = State.buildRoleIndex();
        const availableRoles = Object.keys(roleIndex).filter(role => roleIndex[role].length > 0);
        const hasSubject = availableRoles.includes('Subject');
        const hasLocation = availableRoles.includes('Location');

        return {
            canGenerate: hasSubject || hasLocation,
            availableRoles,
            missingRoles: ['Subject', 'Location', 'Style', 'Modifier'].filter(r => !availableRoles.includes(r))
        };
    }
};
