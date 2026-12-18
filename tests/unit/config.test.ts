import { describe, it, expect } from 'vitest';
import {
    Config,
    ALL_DEFAULTS,
    isValidApiKeyFormat,
    getConfigDiff,
    exportConfigForDebug,
    getEffectivePrompt
} from '../../js/config.js';

describe('config logic', () => {
    it('validates provider API key formats accurately', () => {
        expect(isValidApiKeyFormat('openrouter', 'sk-or-v1-1234567890abcdef1234567890').isValid).toBe(true);
        expect(isValidApiKeyFormat('openrouter', 'bad-key').isValid).toBe(false);
        expect(isValidApiKeyFormat('gemini', 'AIzaSy123456789012345678901234567890').isValid).toBe(true);
        expect(isValidApiKeyFormat('groq', 'gsk_1234567890abcdef1234567890').isValid).toBe(true);
        expect(isValidApiKeyFormat('custom', '').isValid).toBe(true);
    });

    it('getConfigDiff never persists API keys and records changed scalar values', () => {
        const prevKey = Config.OPENROUTER_API_KEY;
        const prevTemp = Config.MODEL_TEMPERATURE;
        Config.OPENROUTER_API_KEY = 'sk-or-v1-secret-should-never-persist';
        Config.MODEL_TEMPERATURE = 1.1;
        try {
            const diff = getConfigDiff();
            expect(diff.OPENROUTER_API_KEY).toBeUndefined();
            expect(diff.MODEL_TEMPERATURE).toBe(1.1);
        } finally {
            Config.OPENROUTER_API_KEY = prevKey;
            Config.MODEL_TEMPERATURE = prevTemp;
        }
    });

    it('exportConfigForDebug omits API keys and returns valid JSON', () => {
        const prevKey = Config.OPENROUTER_API_KEY;
        const prevTemp = Config.MODEL_TEMPERATURE;
        Config.OPENROUTER_API_KEY = 'sk-or-v1-topsecret';
        Config.MODEL_TEMPERATURE = 0.9;
        try {
            const exported = JSON.parse(exportConfigForDebug());
            expect(exported.configDiff.OPENROUTER_API_KEY).toBeUndefined();
            expect(exported.configDiff.MODEL_TEMPERATURE).toBe(0.9);
            expect(ALL_DEFAULTS.MODEL_TEMPERATURE).toBeDefined();
        } finally {
            Config.OPENROUTER_API_KEY = prevKey;
            Config.MODEL_TEMPERATURE = prevTemp;
        }
    });

    it('getEffectivePrompt falls back to DEFAULT_* prompts when custom prompt is empty', () => {
        expect(getEffectivePrompt('system')).toBe(Config.CUSTOM_SYSTEM_PROMPT || Config.DEFAULT_SYSTEM_PROMPT);
        expect(getEffectivePrompt('suggest')).toBe(Config.CUSTOM_SUGGEST_PROMPT || Config.DEFAULT_SUGGEST_ITEM_PROMPT);
        expect(getEffectivePrompt('template')).toBe(Config.CUSTOM_TEMPLATE_PROMPT || Config.DEFAULT_TEMPLATE_PROMPT);
    });
});
