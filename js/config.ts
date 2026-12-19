import { UI } from './ui.js';
import { encrypt, decrypt } from './crypto.js';
import { validate, type SchemaNode } from './schema-validator.js';

export interface AppConfig {
    CONFIG_STORAGE_KEY: string;
    STORAGE_KEY: string;
    HISTORY_KEY: string;
    HISTORY_LIMIT: number;
    SEARCH_DEBOUNCE_DELAY: number;
    DEFAULT_SYSTEM_PROMPT: string;
    DEFAULT_SUGGEST_ITEM_PROMPT: string;
    DEFAULT_TEMPLATE_PROMPT: string;
    DEFAULT_DEDUPLICATE_PROMPT: string;
    API_URL_CUSTOM: string;
    MODEL_NAME_GEMINI: string;
    MODEL_NAME_OPENROUTER: string;
    MODEL_NAME_GROQ: string;
    MODEL_NAME_CUSTOM: string;
    API_ENDPOINT: string;
    CUSTOM_SYSTEM_PROMPT: string | null;
    CUSTOM_SUGGEST_PROMPT: string | null;
    CUSTOM_TEMPLATE_PROMPT: string | null;
    PREFERRED_VIEW: string;
    MODEL_TEMPERATURE: number;
    MODEL_MAX_TOKENS: number;
    MODEL_TOP_P: number;
    MODEL_TOP_K: number;
    MODEL_FREQUENCY_PENALTY: number;
    MODEL_PRESENCE_PENALTY: number;
    MODEL_REPETITION_PENALTY: number;
    MODEL_MIN_P: number;
    MODEL_TOP_A: number;
    MODEL_SEED: number;
    MODEL_REASONING_EFFORT: string;
    MODEL_REASONING_MAX_TOKENS: number;
    MINDMAP_FONT_SIZE_CATEGORY: number;
    MINDMAP_FONT_SIZE_LIST: number;
    MINDMAP_FONT_SIZE_WILDCARD: number;
    DEFAULT_WILDCARDS_VISIBLE: boolean;
    ENABLE_ANIMATIONS: boolean;
    COMPACT_CARD_MODE: boolean;
    AUTO_SAVE_INTERVAL: number;
    CARD_HEIGHT: number;
    STORAGE_PROFILE: string;
    USE_HYBRID_ENGINE: boolean;
    TEMPLATE_MODE: string;
    SHOW_GUIDANCE_STEP: boolean;
    LOG_MAX_ENTRIES: number;
    LOG_AUTO_DELETE_DAYS: number;
    ENABLE_PROMPT_CACHING: boolean;
    CACHE_TTL: string;
    MAX_CONCURRENT_API_REQUESTS: number;
    API_CACHE_MAX_SIZE: number;
    GEMINI_API_KEY?: string;
    OPENROUTER_API_KEY?: string;
    GROQ_API_KEY?: string;
    CUSTOM_API_KEY?: string;
    MINDMAP_CATEGORY_FONT_SIZE?: number;
    MINDMAP_NODE_FONT_SIZE?: number;
    [key: string]: any;
}

const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const VALID_PROVIDERS = new Set(['gemini', 'openrouter', 'groq', 'custom']);

const CONFIG_CONSTANTS = {
    CONFIG_STORAGE_KEY: 'wildcardGeneratorConfig_v1',
    STORAGE_KEY: 'wildcardGeneratorState_v12',
    HISTORY_KEY: 'wildcardGeneratorHistory_v12',
    HISTORY_LIMIT: 50,
    SEARCH_DEBOUNCE_DELAY: 700,
    DEFAULT_SYSTEM_PROMPT:
        'You are a creative assistant for generating wildcards for AI image prompts. You will be given a category path, a list of existing wildcards, and optional custom instructions. Your task is to generate {count} more diverse and creative wildcards that fit the category. Do not repeat any from the existing list. Follow all custom instructions. Return ONLY the new wildcards as a JSON array of strings. Ensure that your response is a valid JSON array of strings, containing exactly {count} unique entries relevant to the category provided.',
    DEFAULT_SUGGEST_ITEM_PROMPT:
        'You are an expert creative assistant. Your task is to suggest {count} new, unique, and descriptive sub-category names for a parent category called \'{parentPath}\'.\n\n**RULES:**\n1. The names must be suitable for use as filenames. Use underscores_between_words.\n2. The names must be specific and creative.\n3. **CRITICAL:** Do NOT include the parent category name (\'{parentPath}\') in your suggestions.\n4. **CRITICAL:** Do NOT use generic placeholders like "new_item", "category_name", or similar variations.\n5. The output MUST be ONLY a valid JSON array of objects. Each object must have a "name" and an "instruction" key.\n\nFor context, you will be given the existing items that are siblings to the one you are suggesting for. Do not suggest items that already exist in the provided structure.',
    DEFAULT_TEMPLATE_PROMPT:
        'You are a Template Architect for AI image prompts.\n\nCreate prompt TEMPLATES using ~~CategoryName~~ syntax that reference the provided wildcard categories.\n\nYou will receive a list of AVAILABLE WILDCARD CATEGORIES wrapped in ~~tildes~~.\n\n**RULES:**\n1. Use ONLY the provided category names in ~~CategoryName~~ format\n2. Each template MUST have at least 2 different categories\n3. Use natural English connectors between categories (doing, at, in, with, near, etc.)\n4. Create varied, semantically coherent scene compositions\n5. Combine subjects, actions, and environments creatively\n\nReturn ONLY a valid JSON array of {count} template strings.',
    DEFAULT_DEDUPLICATE_PROMPT:
        'You are an expert at organizing data. For each duplicate wildcard, determine which category path is the BEST semantic fit based on the category names. Choose the category that most naturally represents the wildcard\'s meaning.\n\nReturn a JSON array with your decisions. For each item, include:\n- "wildcard": the normalized wildcard text\n- "keep_path": the full path to the category that should keep this wildcard',
    SHOW_GUIDANCE_STEP: true,
    ENABLE_PROMPT_CACHING: true,
    CACHE_TTL: '1h'
};

const configSchema: SchemaNode = {
    type: 'OBJECT',
    properties: {
        API_URL_CUSTOM: { type: 'STRING' },
        MODEL_NAME_GEMINI: { type: 'STRING' },
        MODEL_NAME_OPENROUTER: { type: 'STRING' },
        MODEL_NAME_GROQ: { type: 'STRING' },
        MODEL_NAME_CUSTOM: { type: 'STRING' },
        API_ENDPOINT: { type: 'STRING' },
        CUSTOM_SYSTEM_PROMPT: { type: 'STRING' },
        CUSTOM_SUGGEST_PROMPT: { type: 'STRING' },
        CUSTOM_TEMPLATE_PROMPT: { type: 'STRING' },
        PREFERRED_VIEW: { type: 'STRING' },
        MODEL_TEMPERATURE: { type: 'NUMBER' },
        MODEL_MAX_TOKENS: { type: 'NUMBER' },
        MODEL_TOP_P: { type: 'NUMBER' },
        MODEL_TOP_K: { type: 'NUMBER' },
        MODEL_FREQUENCY_PENALTY: { type: 'NUMBER' },
        MODEL_PRESENCE_PENALTY: { type: 'NUMBER' },
        MODEL_REPETITION_PENALTY: { type: 'NUMBER' },
        MODEL_MIN_P: { type: 'NUMBER' },
        MODEL_TOP_A: { type: 'NUMBER' },
        MODEL_SEED: { type: 'NUMBER' },
        MODEL_REASONING_EFFORT: { type: 'STRING' },
        MODEL_REASONING_MAX_TOKENS: { type: 'NUMBER' },
        MINDMAP_FONT_SIZE_CATEGORY: { type: 'NUMBER' },
        MINDMAP_FONT_SIZE_LIST: { type: 'NUMBER' },
        MINDMAP_FONT_SIZE_WILDCARD: { type: 'NUMBER' },
        DEFAULT_WILDCARDS_VISIBLE: { type: 'BOOLEAN' },
        ENABLE_ANIMATIONS: { type: 'BOOLEAN' },
        COMPACT_CARD_MODE: { type: 'BOOLEAN' },
        AUTO_SAVE_INTERVAL: { type: 'NUMBER' },
        CARD_HEIGHT: { type: 'NUMBER' },
        STORAGE_PROFILE: { type: 'STRING' },
        USE_HYBRID_ENGINE: { type: 'BOOLEAN' },
        TEMPLATE_MODE: { type: 'STRING' },
        SHOW_GUIDANCE_STEP: { type: 'BOOLEAN' },
        LOG_MAX_ENTRIES: { type: 'NUMBER' },
        LOG_AUTO_DELETE_DAYS: { type: 'NUMBER' },
        ENABLE_PROMPT_CACHING: { type: 'BOOLEAN' },
        CACHE_TTL: { type: 'STRING' },
        MINDMAP_CATEGORY_FONT_SIZE: { type: 'NUMBER' },
        MINDMAP_NODE_FONT_SIZE: { type: 'NUMBER' },
        MAX_CONCURRENT_API_REQUESTS: { type: 'NUMBER' },
        API_CACHE_MAX_SIZE: { type: 'NUMBER' }
    }
};

const USER_DEFAULTS = {
    API_URL_CUSTOM: 'http://127.0.0.1:1234/v1',
    MODEL_NAME_GEMINI: '',
    MODEL_NAME_OPENROUTER: '',
    MODEL_NAME_GROQ: '',
    MODEL_NAME_CUSTOM: '',
    API_ENDPOINT: 'openrouter',
    CUSTOM_SYSTEM_PROMPT: null as string | null,
    CUSTOM_SUGGEST_PROMPT: null as string | null,
    CUSTOM_TEMPLATE_PROMPT: null as string | null,
    PREFERRED_VIEW: 'list',
    MODEL_TEMPERATURE: 0.7,
    MODEL_MAX_TOKENS: 1000,
    MODEL_TOP_P: 1.0,
    MODEL_TOP_K: 0,
    MODEL_FREQUENCY_PENALTY: 0.0,
    MODEL_PRESENCE_PENALTY: 0.0,
    MODEL_REPETITION_PENALTY: 1.0,
    MODEL_MIN_P: 0.0,
    MODEL_TOP_A: 0.0,
    MODEL_SEED: 0,
    MODEL_REASONING_EFFORT: 'default',
    MODEL_REASONING_MAX_TOKENS: 0,
    MINDMAP_FONT_SIZE_CATEGORY: 96,
    MINDMAP_FONT_SIZE_LIST: 64,
    MINDMAP_FONT_SIZE_WILDCARD: 20,
    DEFAULT_WILDCARDS_VISIBLE: true,
    ENABLE_ANIMATIONS: true,
    COMPACT_CARD_MODE: false,
    AUTO_SAVE_INTERVAL: 0,
    CARD_HEIGHT: 54,
    STORAGE_PROFILE: 'default',
    USE_HYBRID_ENGINE: false,
    TEMPLATE_MODE: 'wildcard',
    SHOW_GUIDANCE_STEP: true,
    LOG_MAX_ENTRIES: 5000,
    LOG_AUTO_DELETE_DAYS: 0,
    ENABLE_PROMPT_CACHING: true,
    CACHE_TTL: '1h',
    MAX_CONCURRENT_API_REQUESTS: 3,
    API_CACHE_MAX_SIZE: 50
};

export const ALL_DEFAULTS: AppConfig = { ...CONFIG_CONSTANTS, ...USER_DEFAULTS };

export const Config: AppConfig = { ...ALL_DEFAULTS };

export async function loadConfig(): Promise<void> {
    try {
        const savedConfig = localStorage.getItem(ALL_DEFAULTS.CONFIG_STORAGE_KEY);
        let parsedConfig: Record<string, any> = {};

        if (savedConfig) {
            try {
                parsedConfig = JSON.parse(savedConfig);
                const { isValid, errors } = validate(parsedConfig, configSchema);
                if (!isValid) {
                    console.warn('Config validation failed, falling back to defaults:', errors);
                    if (UI && UI.showNotification) {
                        UI.showNotification('Corrupted configuration detected. Falling back to defaults.', false);
                    }
                    parsedConfig = {};
                } else {
                    let scrubbed = false;
                    for (const key of Object.keys(parsedConfig)) {
                        if (key.includes('API_KEY') || UNSAFE_KEYS.has(key)) {
                            delete parsedConfig[key];
                            scrubbed = true;
                        }
                    }
                    if (scrubbed) {
                        localStorage.setItem(ALL_DEFAULTS.CONFIG_STORAGE_KEY, JSON.stringify(parsedConfig));
                    }
                }
            } catch (e) {
                console.warn('Failed to parse saved config, falling back to defaults:', e);
                parsedConfig = {};
            }
        }

        Object.assign(Config, ALL_DEFAULTS, parsedConfig);

        if (Config.MINDMAP_CATEGORY_FONT_SIZE && !savedConfig?.includes('MINDMAP_FONT_SIZE_CATEGORY')) {
            Config.MINDMAP_FONT_SIZE_CATEGORY = Config.MINDMAP_CATEGORY_FONT_SIZE;
            delete Config.MINDMAP_CATEGORY_FONT_SIZE;
        }
        if (Config.MINDMAP_NODE_FONT_SIZE && !savedConfig?.includes('MINDMAP_FONT_SIZE_LIST')) {
            Config.MINDMAP_FONT_SIZE_LIST = Config.MINDMAP_NODE_FONT_SIZE;
            delete Config.MINDMAP_NODE_FONT_SIZE;
        }

        const loadKey = async (keyName: string): Promise<string> => {
            const saved = localStorage.getItem(`wildcards_api_key_${keyName}`);
            if (saved) {
                try {
                    const parsed = JSON.parse(saved);
                    if (parsed && parsed.iv && parsed.encrypted) {
                        try {
                            const iv = Uint8Array.from(atob(parsed.iv), c => c.charCodeAt(0));
                            const encrypted = Uint8Array.from(atob(parsed.encrypted), c => c.charCodeAt(0));
                            const decrypted = await decrypt({ iv, encrypted });
                            return decrypted || '';
                        } catch (decryptError) {
                            console.error(`Failed to decrypt key for ${keyName}:`, decryptError);
                            return '';
                        }
                    }
                } catch {
                    try {
                        return atob(saved);
                    } catch {
                        return '';
                    }
                }
            }
            return '';
        };

        Config.GEMINI_API_KEY = await loadKey('gemini');
        Config.OPENROUTER_API_KEY = await loadKey('openrouter');
        Config.GROQ_API_KEY = await loadKey('groq');
        Config.CUSTOM_API_KEY = await loadKey('custom');
    } catch (error) {
        console.error('Failed to load configuration:', error);
        Object.assign(Config, ALL_DEFAULTS);
    }
}

let lastSaveToastTime = 0;

export async function saveConfig(): Promise<void> {
    try {
        const changedConfig = getConfigDiff();
        localStorage.setItem(Config.CONFIG_STORAGE_KEY, JSON.stringify(changedConfig));

        if (UI && UI.showToast) {
            const now = Date.now();
            if (now - lastSaveToastTime > 1000) {
                UI.showToast('Configuration saved.', 'success');
                lastSaveToastTime = now;
            }
        }
    } catch (error) {
        console.error('Failed to save config:', error);
        const msg = error instanceof Error ? error.message : String(error);
        if (UI && UI.showNotification) UI.showNotification(`Error saving configuration: ${msg}`);
    }
}

export function updateConfigValue(key: string, value: unknown): void {
    if (typeof value === 'number' && !Number.isFinite(value)) return;
    if (typeof value === 'string' && value.trim() === '') return;
    if (UNSAFE_KEYS.has(key) || key.includes('API_KEY') || key.startsWith('DEFAULT_')) return;

    if (Object.prototype.hasOwnProperty.call(Config, key)) {
        if (typeof Config[key] === 'number') {
            const parsed = Number(value);
            if (Number.isFinite(parsed)) {
                Config[key] = parsed;
            } else {
                return;
            }
        } else {
            Config[key] = value;
        }
        void saveConfig();
    }
}

export function arrayBufferToBase64(buffer: ArrayBuffer | ArrayBufferView): string {
    let binary = '';
    const bytes = buffer instanceof ArrayBuffer
        ? new Uint8Array(buffer)
        : new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
    for (let i = 0; i < bytes.byteLength; i++) {
        binary += String.fromCharCode(bytes[i]);
    }
    return btoa(binary);
}

export interface ApiKeyFormatValidation {
    isValid: boolean;
    error: string | null;
}

export function isValidApiKeyFormat(provider: string, key: unknown): ApiKeyFormatValidation {
    if (!key) return { isValid: true, error: null };

    if (typeof key !== 'string') {
        return { isValid: false, error: 'Key must be a string' };
    }

    const k = key.trim();
    const p = typeof provider === 'string' ? provider.toLowerCase() : '';

    switch (p) {
        case 'openrouter':
            if (!k.startsWith('sk-or-')) {
                return { isValid: false, error: 'OpenRouter keys typically start with "sk-or-"' };
            }
            break;
        case 'gemini':
            if (!k.startsWith('AIzaSy')) {
                return { isValid: false, error: 'Gemini keys typically start with "AIzaSy"' };
            }
            break;
        case 'groq':
            if (!k.startsWith('gsk_')) {
                return { isValid: false, error: 'Groq keys typically start with "gsk_"' };
            }
            break;
    }
    return { isValid: true, error: null };
}

export async function saveApiKey(provider: string, key: string, persist: boolean): Promise<ApiKeyFormatValidation> {
    const normalizedProvider = typeof provider === 'string' ? provider.toLowerCase() : '';
    if (!VALID_PROVIDERS.has(normalizedProvider)) {
        return { isValid: false, error: `Unknown provider: ${provider}` };
    }
    const validation = isValidApiKeyFormat(normalizedProvider, key);

    const configKey = `${normalizedProvider.toUpperCase()}_API_KEY`;
    Config[configKey] = key;

    const storageKey = `wildcards_api_key_${normalizedProvider}`;
    if (persist) {
        const encryptedData = await encrypt(key);
        if (encryptedData) {
            const dataToStore = {
                iv: arrayBufferToBase64(encryptedData.iv),
                encrypted: arrayBufferToBase64(encryptedData.encrypted)
            };
            localStorage.setItem(storageKey, JSON.stringify(dataToStore));
        }
    } else {
        localStorage.removeItem(storageKey);
    }

    return validation;
}

export function isUsingDefault(key: string): boolean {
    if (!key || typeof key !== 'string' || !Object.prototype.hasOwnProperty.call(ALL_DEFAULTS, key)) {
        return false;
    }
    return Config[key] === ALL_DEFAULTS[key];
}

export function resetToDefault(key: string): void {
    if (key === 'CUSTOM_SYSTEM_PROMPT') {
        Config.CUSTOM_SYSTEM_PROMPT = null;
        void saveConfig();
    } else if (key === 'CUSTOM_SUGGEST_PROMPT') {
        Config.CUSTOM_SUGGEST_PROMPT = null;
        void saveConfig();
    } else if (key === 'CUSTOM_TEMPLATE_PROMPT') {
        Config.CUSTOM_TEMPLATE_PROMPT = null;
        void saveConfig();
    } else if (key === 'API_ENDPOINT') {
        Config.API_ENDPOINT = 'openrouter';
        void saveConfig();
    }
}

export function getEffectivePrompt(key: 'system' | 'suggest' | 'template' | string): string {
    if (key === 'system') {
        return Config.CUSTOM_SYSTEM_PROMPT !== null
            ? Config.CUSTOM_SYSTEM_PROMPT
            : Config.DEFAULT_SYSTEM_PROMPT;
    }
    if (key === 'suggest') {
        return Config.CUSTOM_SUGGEST_PROMPT !== null
            ? Config.CUSTOM_SUGGEST_PROMPT
            : Config.DEFAULT_SUGGEST_ITEM_PROMPT;
    }
    if (key === 'template') {
        return Config.CUSTOM_TEMPLATE_PROMPT !== null
            ? Config.CUSTOM_TEMPLATE_PROMPT
            : Config.DEFAULT_TEMPLATE_PROMPT;
    }
    return '';
}

export function setCustomPrompt(key: 'system' | 'suggest' | 'template' | string, value: string): void {
    if (key === 'system') {
        Config.CUSTOM_SYSTEM_PROMPT = value === Config.DEFAULT_SYSTEM_PROMPT ? null : value;
    } else if (key === 'suggest') {
        Config.CUSTOM_SUGGEST_PROMPT = value === Config.DEFAULT_SUGGEST_ITEM_PROMPT ? null : value;
    } else if (key === 'template') {
        Config.CUSTOM_TEMPLATE_PROMPT = value === Config.DEFAULT_TEMPLATE_PROMPT ? null : value;
    }
    void saveConfig();
}

export function getConfigDiff(): Record<string, any> {
    const changedConfig: Record<string, any> = {};
    for (const key in Config) {
        if (key.includes('API_KEY')) continue;

        if (Object.prototype.hasOwnProperty.call(Config, key)) {
            if (Object.prototype.hasOwnProperty.call(ALL_DEFAULTS, key)) {
                if (JSON.stringify(Config[key]) !== JSON.stringify(ALL_DEFAULTS[key])) {
                    changedConfig[key] = Config[key];
                }
            } else {
                changedConfig[key] = Config[key];
            }
        }
    }
    return changedConfig;
}

export function exportConfigForDebug(): string {
    const diff = getConfigDiff();
    for (const key of Object.keys(diff)) {
        if (key.includes('API_KEY')) {
            delete diff[key];
        }
    }

    const payload = {
        _comment: 'Wildcards Generator Debug Config',
        timestamp: new Date().toISOString(),
        userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : 'node',
        configDiff: diff
    };

    return JSON.stringify(payload, null, 2);
}
