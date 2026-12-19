import { Config } from './config.js';
import YAML from 'yaml';
import { debounce, type DebouncedFunction } from './utils.js';

const RESERVED_KEYS = new Set(['instruction', '_id', 'wildcards']);
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export type WildcardTree = Record<string, any>;

export interface RawAppState {
    wildcards: WildcardTree;
    systemPrompt: string;
    suggestItemPrompt: string;
    pinnedCategories: string[];
    availableModels: any[];
    [key: string]: any;
}

export interface DiffChange {
    path: string[];
    type: 'add' | 'remove' | 'modify';
    value?: unknown;
    oldValue?: unknown;
}

export interface DuplicateLocation {
    path: string;
    original: string;
    index: number;
}

export interface DuplicateGroup {
    normalized: string;
    locations: DuplicateLocation[];
    count: number;
}

export interface CategoryTag {
    role: string;
    type: string;
    confidence: number;
    source?: 'user' | 'heuristic' | 'llm';
    updatedAt?: number;
}

export function generateNodeId(): string {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return crypto.randomUUID().slice(0, 8);
    }
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

const HEURISTIC_RULES: Array<{ pattern: RegExp; role: string; type: string }> = [
    { pattern: /character|person|people|hero|villain|protagonist|antagonist|npc/i, role: 'Subject', type: 'Person' },
    { pattern: /creature|animal|beast|monster|mythical|fantasy/i, role: 'Subject', type: 'Creature' },
    { pattern: /robot|android|mech|cyborg|ai_entity/i, role: 'Subject', type: 'Synthetic' },
    { pattern: /location|place|environment|scene|background|setting|landscape|terrain/i, role: 'Location', type: 'Environment' },
    { pattern: /interior|room|indoor/i, role: 'Location', type: 'Indoor' },
    { pattern: /exterior|outdoor|nature/i, role: 'Location', type: 'Outdoor' },
    { pattern: /city|urban|street|building/i, role: 'Location', type: 'Urban' },
    { pattern: /style|art|painter|artist|technique|aesthetic|movement/i, role: 'Style', type: 'Artistic' },
    { pattern: /render|3d|cgi|digital/i, role: 'Style', type: 'Digital' },
    { pattern: /photo|realistic|photography/i, role: 'Style', type: 'Photographic' },
    { pattern: /color|colour|palette|hue/i, role: 'Modifier', type: 'Color' },
    { pattern: /mood|emotion|atmosphere|feeling|tone/i, role: 'Modifier', type: 'Mood' },
    { pattern: /lighting|light|shadow|illumination/i, role: 'Modifier', type: 'Lighting' },
    { pattern: /weather|rain|snow|storm|sunny/i, role: 'Modifier', type: 'Weather' },
    { pattern: /time|era|period|decade|century/i, role: 'Modifier', type: 'TimePeriod' },
    { pattern: /outfit|clothing|costume|dress|wear|fashion/i, role: 'Wearable', type: 'Clothing' },
    { pattern: /accessory|accessories|jewelry|hat|glasses/i, role: 'Wearable', type: 'Accessory' },
    { pattern: /armor|weapon|gear|equipment/i, role: 'Wearable', type: 'Equipment' },
    { pattern: /object|item|prop|thing|artifact/i, role: 'Object', type: 'General' },
    { pattern: /vehicle|car|ship|plane|transport/i, role: 'Object', type: 'Vehicle' },
    { pattern: /food|drink|cuisine|meal/i, role: 'Object', type: 'Food' },
    { pattern: /action|pose|posture|gesture|activity/i, role: 'Action', type: 'Pose' },
    { pattern: /expression|face|facial/i, role: 'Action', type: 'Expression' }
];

export const ROLE_DESCRIPTIONS: Record<string, string> = {
    Subject: 'People, characters, creatures, beings (living things)',
    Location: 'Places, environments, scenes, backgrounds',
    Style: 'Art styles, techniques, aesthetics, artists',
    Modifier: 'Colors, moods, lighting, weather, time periods',
    Wearable: 'Clothing, outfits, accessories, armor',
    Object: 'Items, props, vehicles, food',
    Action: 'Poses, expressions, activities'
};

const VALID_ROLES = new Set(Object.keys(ROLE_DESCRIPTIONS));

const proxyToRaw = new WeakMap<object, object>();

type ProxyChangeCallback = (
    path: Array<string | symbol>,
    value: unknown,
    target: object,
    type: 'set' | 'delete'
) => void;

export function createDeepProxy<T>(
    target: T,
    path: Array<string | symbol> = [],
    onChange?: ProxyChangeCallback,
    cache: WeakMap<object, { proxy: object; pathKey: string }> = new WeakMap()
): T {
    if (typeof target !== 'object' || target === null) {
        return target;
    }

    const rawTarget = (proxyToRaw.get(target as object) || target) as Record<string | symbol, any>;
    const pathKey = path.map(String).join('\0');

    const cached = cache.get(rawTarget);
    if (cached && cached.pathKey === pathKey) {
        return cached.proxy as T;
    }

    const handler: ProxyHandler<Record<string | symbol, any>> = {
        get(t, property, receiver) {
            const value = Reflect.get(t, property, receiver);
            if (typeof value === 'object' && value !== null) {
                const rawVal = proxyToRaw.get(value) || value;
                const childPath = [...path, property];
                const childKey = childPath.map(String).join('\0');
                const existing = cache.get(rawVal);
                if (existing && existing.pathKey === childKey) {
                    return existing.proxy;
                }
                return createDeepProxy(rawVal, childPath, onChange, cache);
            }
            return value;
        },
        set(t, property, value, receiver) {
            const rawVal = (typeof value === 'object' && value !== null && proxyToRaw.get(value)) || value;
            const oldValue = t[property];
            const success = Reflect.set(t, property, rawVal, receiver);

            if (success && oldValue !== rawVal) {
                if (typeof rawVal === 'object' && rawVal !== null) {
                    cache.delete(rawVal);
                }
                onChange?.([...path, property], rawVal, t, 'set');
            }
            return success;
        },
        deleteProperty(t, property) {
            const oldValue = t[property];
            const success = Reflect.deleteProperty(t, property);
            if (success) {
                if (typeof oldValue === 'object' && oldValue !== null) {
                    cache.delete(proxyToRaw.get(oldValue) || oldValue);
                }
                onChange?.([...path, property], undefined, t, 'delete');
            }
            return success;
        }
    };

    const proxy = new Proxy(rawTarget, handler);
    proxyToRaw.set(proxy, rawTarget);
    cache.set(rawTarget, { proxy, pathKey });
    return proxy as T;
}

export function deepDiff(oldObj: any, newObj: any, path: string[] = []): DiffChange[] {
    const changes: DiffChange[] = [];

    if (
        typeof oldObj !== 'object' || oldObj === null ||
        typeof newObj !== 'object' || newObj === null
    ) {
        if (oldObj !== newObj) {
            changes.push({ path, type: 'modify', value: newObj, oldValue: oldObj });
        }
        return changes;
    }

    if (Array.isArray(oldObj) && Array.isArray(newObj)) {
        if (JSON.stringify(oldObj) !== JSON.stringify(newObj)) {
            changes.push({ path, type: 'modify', value: newObj, oldValue: oldObj });
        }
        return changes;
    }

    const allKeys = new Set([...Object.keys(oldObj), ...Object.keys(newObj)]);

    for (const key of allKeys) {
        const newPath = [...path, key];
        const oldVal = oldObj[key];
        const newVal = newObj[key];

        if (!(key in oldObj)) {
            changes.push({ path: newPath, type: 'add', value: newVal });
        } else if (!(key in newObj)) {
            changes.push({ path: newPath, type: 'remove', oldValue: oldVal });
        } else if (
            typeof oldVal === 'object' && oldVal !== null &&
            typeof newVal === 'object' && newVal !== null &&
            !Array.isArray(oldVal) && !Array.isArray(newVal)
        ) {
            changes.push(...deepDiff(oldVal, newVal, newPath));
        } else {
            if (JSON.stringify(oldVal) !== JSON.stringify(newVal)) {
                changes.push({ path: newPath, type: 'modify', value: newVal, oldValue: oldVal });
            }
        }
    }

    return changes;
}

export const State = {
    _rawData: {
        wildcards: {},
        systemPrompt: '',
        suggestItemPrompt: '',
        pinnedCategories: [],
        availableModels: []
    } as RawAppState,
    state: null as unknown as RawAppState,
    _debouncedSave: null as DebouncedFunction<() => void> | null,

    readyPromise: null as Promise<boolean> | null,
    _resolveReady: null as ((value: boolean) => void) | null,

    _cachedDuplicates: null as { duplicates: DuplicateGroup[]; duplicateMap: Set<string> } | null,
    _duplicatesCacheValid: false,

    history: [] as string[],
    historyIndex: -1,

    categoryTags: {} as Record<string, any>,
    tagVersion: 0,

    _lifecycleBound: false,
    _suppressAutoSort: false,

    events: new EventTarget(),

    async init(): Promise<void> {
        this.readyPromise = new Promise(resolve => {
            this._resolveReady = resolve;
        });

        this.loadState();
        this.loadCategoryTags();

        const hasData = localStorage.getItem(Config.STORAGE_KEY);
        const hasWildcards = hasData && this._rawData.wildcards && Object.keys(this._rawData.wildcards).length > 0;

        if (!hasWildcards) {
            await this.resetState(false);
        }

        this.loadHistory();
        this._initProxy();
        this.events.dispatchEvent(new CustomEvent('state-reset'));

        if (!this._lifecycleBound) {
            this._lifecycleBound = true;
            const flushPending = () => this.flushState();
            window.addEventListener('beforeunload', flushPending);
            window.addEventListener('pagehide', flushPending);
        }

        if (this._resolveReady) this._resolveReady(true);
    },

    _initProxy(): void {
        this._debouncedSave = debounce(() => this._saveToLocalStorage(), 250);

        this.state = createDeepProxy(this._rawData, [], (path, value, target, type) => {
            const lastKey = path[path.length - 1];

            if (
                !this._suppressAutoSort &&
                Array.isArray(target) &&
                path.length >= 2 &&
                path[path.length - 2] === 'wildcards' &&
                lastKey !== 'length'
            ) {
                target.sort((a, b) => String(a || '').localeCompare(String(b || '')));
            }

            if (path[0] === 'wildcards' && path.length >= 2) {
                const subPath = path.slice(1);
                const isInsideWildcardsArray = subPath.includes('wildcards');
                const isMetaKey = lastKey === 'instruction' || lastKey === '_id';
                if (!isInsideWildcardsArray && !isMetaKey && (type === 'set' || type === 'delete')) {
                    this.tagVersion++;
                    this.saveCategoryTags();
                }
            }

            this._duplicatesCacheValid = false;
            this._debouncedSave?.();

            const event = new CustomEvent('state-updated', {
                detail: {
                    path,
                    pathString: path.map(String).join('.'),
                    value,
                    type: type || 'set'
                }
            });
            this.events.dispatchEvent(event);
        });
    },

    _saveToLocalStorage(): void {
        try {
            localStorage.setItem(Config.STORAGE_KEY, JSON.stringify(this._rawData));
        } catch (e: any) {
            console.error('Failed to save state:', e);
            if (e && (e.name === 'QuotaExceededError' || e.code === 22 || e.code === 1014)) {
                this.events.dispatchEvent(new CustomEvent('notification', {
                    detail: 'Browser storage is full — recent changes could not be saved. Export your YAML backup and clear old history.'
                }));
            }
        }
    },

    flushState(): void {
        this._debouncedSave?.flush();
    },

    loadState(): void {
        try {
            const savedState = localStorage.getItem(Config.STORAGE_KEY);
            if (savedState) {
                const parsed = JSON.parse(savedState);
                if (parsed.wildcards) {
                    this._rawData = parsed;
                    this._rawData.systemPrompt = this._rawData.systemPrompt || Config.DEFAULT_SYSTEM_PROMPT;
                    this._rawData.suggestItemPrompt = this._rawData.suggestItemPrompt || Config.DEFAULT_SUGGEST_ITEM_PROMPT;
                    return;
                }
            }
        } catch (error) {
            console.error('Failed to load state', error);
        }
    },

    async resetState(notify = true): Promise<void> {
        try {
            const response = await fetch('data/initial-data.yaml');

            if (response.ok) {
                const text = await response.text();
                const doc = YAML.parseDocument(text);
                if (doc.errors && doc.errors.length > 0) {
                    console.error('YAML Parse Errors:', doc.errors);
                    throw new Error('YAML Parsing failed');
                }
                const newData = this.processYamlNode(doc.contents);

                this._rawData.wildcards = (newData && typeof newData === 'object' && !Array.isArray(newData)) ? newData : {};
                this._rawData.systemPrompt = Config.DEFAULT_SYSTEM_PROMPT;
                this._rawData.suggestItemPrompt = Config.DEFAULT_SUGGEST_ITEM_PROMPT;
                this._rawData.pinnedCategories = [];

                this._saveToLocalStorage();
                this.clearHistory();
                this.saveStateToHistory();
                this._initProxy();

                this._duplicatesCacheValid = false;
                this.events.dispatchEvent(new CustomEvent('state-reset'));
                if (notify) this.events.dispatchEvent(new CustomEvent('notification', { detail: 'State reset to defaults.' }));
            } else {
                console.error(`Fetch failed: ${response.status} ${response.statusText}`);
                throw new Error(`Could not load initial-data.yaml: ${response.status}`);
            }
        } catch (e) {
            console.error('Reset failed', e);
            this._rawData.wildcards = {};
            this._rawData.systemPrompt = '';
            this._saveToLocalStorage();
            this._initProxy();
            this._duplicatesCacheValid = false;
            this.events.dispatchEvent(new CustomEvent('state-reset'));
        } finally {
            if (this._resolveReady) this._resolveReady(true);
        }
    },

    clearHistory(): void {
        this.history = [];
        this.historyIndex = -1;
        localStorage.removeItem(Config.HISTORY_KEY);
    },

    saveStateToHistory(): void {
        const stateStr = JSON.stringify(this._rawData);
        if (this.historyIndex >= 0 && this.history[this.historyIndex] === stateStr) {
            return;
        }

        if (this.historyIndex < this.history.length - 1) {
            this.history = this.history.slice(0, this.historyIndex + 1);
        }
        this.history.push(stateStr);
        if (this.history.length > Config.HISTORY_LIMIT) {
            this.history.shift();
        }
        this.historyIndex = this.history.length - 1;
        this._saveHistoryToStorage();
    },

    loadHistory(): void {
        try {
            const h = localStorage.getItem(Config.HISTORY_KEY);
            if (h) {
                this.history = JSON.parse(h);
                this.historyIndex = this.history.length - 1;
            } else {
                this.history = [JSON.stringify(this._rawData)];
                this.historyIndex = 0;
            }
        } catch (e) {
            console.error(e);
            this.history = [];
        }
    },

    _saveHistoryToStorage(): void {
        try {
            localStorage.setItem(Config.HISTORY_KEY, JSON.stringify(this.history));
        } catch (e: any) {
            if (e?.name === 'QuotaExceededError' || e?.code === 22 || e?.code === 1014) {
                console.warn('LocalStorage quota exceeded, trimming history...');
                const halfSize = Math.max(5, Math.floor(this.history.length / 2));
                this.history = this.history.slice(-halfSize);
                this.historyIndex = Math.min(this.historyIndex, this.history.length - 1);
                try {
                    localStorage.setItem(Config.HISTORY_KEY, JSON.stringify(this.history));
                } catch {
                    console.error('Still over quota after trim, clearing history');
                    this.clearHistory();
                }
            } else {
                console.error('Failed to save history:', e);
            }
        }
    },

    undo(): boolean {
        if (this.historyIndex > 0) {
            const oldData = this._rawData;
            let newData: RawAppState;
            try {
                newData = JSON.parse(this.history[this.historyIndex - 1]);
            } catch (e) {
                console.error('Failed to parse undo snapshot:', e);
                return false;
            }
            this.historyIndex--;
            const changes = deepDiff(oldData, newData);

            this._rawData = newData;
            this._saveHistoryToStorage();
            this._saveToLocalStorage();
            this._initProxy();
            this._duplicatesCacheValid = false;

            if (changes.length > 0 && changes.length < 50) {
                this.events.dispatchEvent(new CustomEvent('state-patch', { detail: changes }));
            } else {
                this.events.dispatchEvent(new CustomEvent('state-reset'));
            }
            return true;
        }
        return false;
    },

    redo(): boolean {
        if (this.historyIndex < this.history.length - 1) {
            const oldData = this._rawData;
            let newData: RawAppState;
            try {
                newData = JSON.parse(this.history[this.historyIndex + 1]);
            } catch (e) {
                console.error('Failed to parse redo snapshot:', e);
                return false;
            }
            this.historyIndex++;
            const changes = deepDiff(oldData, newData);

            this._rawData = newData;
            this._saveHistoryToStorage();
            this._saveToLocalStorage();
            this._initProxy();
            this._duplicatesCacheValid = false;

            if (changes.length > 0 && changes.length < 50) {
                this.events.dispatchEvent(new CustomEvent('state-patch', { detail: changes }));
            } else {
                this.events.dispatchEvent(new CustomEvent('state-reset'));
            }
            return true;
        }
        return false;
    },

    getObjectByPath(path: string): any {
        if (!path) return this.state.wildcards;
        let obj = this.state.wildcards;
        let start = 0;
        let pos: number;
        while (true) {
            pos = path.indexOf('/', start);
            const key = pos === -1 ? path.substring(start) : path.substring(start, pos);
            if (UNSAFE_KEYS.has(key)) return undefined;
            if (obj === undefined || obj === null || !Object.prototype.hasOwnProperty.call(obj, key)) return undefined;
            obj = obj[key];
            if (pos === -1) break;
            start = pos + 1;
        }
        return obj;
    },

    getParentObjectByPath(path: string): any {
        if (!path || !path.includes('/')) return this.state.wildcards;
        const parentPath = path.substring(0, path.lastIndexOf('/'));
        return this.getObjectByPath(parentPath);
    },

    processYamlNode(node: any): any {
        if (YAML.isMap(node)) {
            const result: Record<string, any> = {};
            node.items.forEach((pair: any) => {
                const key = String(pair.key?.value ?? pair.key);
                if (UNSAFE_KEYS.has(key)) return;
                const valueNode = pair.value;
                let instruction = '';
                if (valueNode && (valueNode.commentBefore || valueNode.comment)) {
                    const raw = String(valueNode.commentBefore || valueNode.comment);
                    const markerIdx = raw.indexOf('instruction:');
                    if (markerIdx !== -1) instruction = raw.slice(markerIdx + 'instruction:'.length).trim();
                }

                const processedValue = this.processYamlNode(valueNode);
                if (typeof processedValue === 'object' && processedValue !== null && !Array.isArray(processedValue)) {
                    processedValue.instruction = instruction;
                    processedValue._id = generateNodeId();
                    result[key] = processedValue;
                } else if (Array.isArray(processedValue)) {
                    result[key] = { _id: generateNodeId(), instruction, wildcards: processedValue };
                } else {
                    result[key] = { _id: generateNodeId(), instruction, wildcards: [String(processedValue)] };
                }
            });
            return result;
        } else if (YAML.isSeq(node)) {
            return node.items.map((item: any) => (item && item.value !== undefined) ? item.value : item);
        } else if (YAML.isScalar(node)) {
            return node.value;
        }
        return {};
    },

    findDuplicates(): { duplicates: DuplicateGroup[]; duplicateMap: Set<string> } {
        if (this._duplicatesCacheValid && this._cachedDuplicates) {
            return this._cachedDuplicates;
        }

        const wildcardMap = new Map<string, DuplicateLocation[]>();

        const scanData = (data: Record<string, any>, path: string) => {
            for (const key of Object.keys(data)) {
                if (RESERVED_KEYS.has(key)) continue;

                const item = data[key];
                const currentPath = path ? `${path}/${key}` : key;

                if (item && item.wildcards && Array.isArray(item.wildcards)) {
                    item.wildcards.forEach((wildcard: string, idx: number) => {
                        const normalized = String(wildcard ?? '').toLowerCase().trim();
                        if (!wildcardMap.has(normalized)) wildcardMap.set(normalized, []);
                        wildcardMap.get(normalized)!.push({ path: currentPath, original: wildcard, index: idx });
                    });
                } else if (typeof item === 'object' && item !== null) {
                    scanData(item, currentPath);
                }
            }
        };

        scanData(this.state.wildcards, '');

        const duplicates: DuplicateGroup[] = [];
        const duplicateNormalized = new Set<string>();

        wildcardMap.forEach((locations, normalized) => {
            if (locations.length > 1) {
                duplicates.push({ normalized, locations, count: locations.length });
                duplicateNormalized.add(normalized);
            }
        });

        duplicates.sort((a, b) => b.count - a.count);

        this._cachedDuplicates = { duplicates, duplicateMap: duplicateNormalized };
        this._duplicatesCacheValid = true;
        return this._cachedDuplicates;
    },

    cleanDuplicates(
        duplicates: DuplicateGroup[],
        strategy: 'shortest-path' | 'longest-path' | 'keep-first' | 'keep-last' | 'ai-smart',
        aiDecisions: Map<string, string> | null = null
    ): number {
        if (!duplicates || duplicates.length === 0) return 0;

        this.saveStateToHistory();
        let removedCount = 0;
        let requiresUpdate = false;

        duplicates.forEach(dupe => {
            let toRemove: DuplicateLocation[];

            if (strategy === 'ai-smart' && aiDecisions) {
                const keepPath = aiDecisions.get(dupe.normalized);
                if (keepPath) {
                    const normalizeDecisionPath = (p: string) =>
                        p.trim().replace(/\s*>\s*/g, '/').replace(/\s+/g, '_').toLowerCase();
                    const normalizedKeep = normalizeDecisionPath(keepPath);
                    const matched = dupe.locations.find(
                        loc => loc.path === keepPath || normalizeDecisionPath(loc.path) === normalizedKeep
                    );
                    toRemove = matched
                        ? dupe.locations.filter(loc => loc !== matched)
                        : dupe.locations.slice(1);
                } else {
                    toRemove = dupe.locations.slice(1);
                }
            } else if (strategy === 'keep-first') {
                toRemove = dupe.locations.slice(1);
            } else if (strategy === 'keep-last') {
                toRemove = dupe.locations.slice(0, -1);
            } else {
                const sortedLocs = [...dupe.locations].sort((a, b) => {
                    const lenA = a.path.split('/').length;
                    const lenB = b.path.split('/').length;
                    if (strategy === 'shortest-path') {
                        if (lenA !== lenB) return lenA - lenB;
                        return a.path.localeCompare(b.path);
                    }
                    if (lenA !== lenB) return lenB - lenA;
                    return a.path.localeCompare(b.path);
                });
                toRemove = sortedLocs.slice(1);
            }

            toRemove.forEach(loc => {
                let parent: any = this._rawData.wildcards;
                for (const part of loc.path.split('/')) {
                    if (UNSAFE_KEYS.has(part)) {
                        parent = undefined;
                        break;
                    }
                    if (parent && Object.prototype.hasOwnProperty.call(parent, part) && parent[part] !== undefined) {
                        parent = parent[part];
                    } else {
                        parent = undefined;
                        break;
                    }
                }

                if (parent && Array.isArray(parent.wildcards)) {
                    const idx = parent.wildcards.indexOf(loc.original);
                    if (idx !== -1) {
                        parent.wildcards.splice(idx, 1);
                        removedCount++;
                        requiresUpdate = true;
                    }
                }
            });
        });

        if (requiresUpdate) {
            this._duplicatesCacheValid = false;
            this.saveStateToHistory();
            this._saveToLocalStorage();
            this.events.dispatchEvent(new CustomEvent('state-reset'));
        }

        return removedCount;
    },

    isTemplateCategory(path: string | null | undefined): boolean {
        return Boolean(path?.startsWith('0_TEMPLATES'));
    },

    getAllWildcardPaths(): Array<{ path: string; name: string; topLevel: string }> {
        const paths: Array<{ path: string; name: string; topLevel: string }> = [];
        const traverse = (obj: Record<string, any>, currentPath: string) => {
            for (const [key, value] of Object.entries(obj)) {
                if (RESERVED_KEYS.has(key)) continue;
                const path = currentPath ? `${currentPath}/${key}` : key;
                if (path.startsWith('0_TEMPLATES')) continue;
                if (value && typeof value === 'object' && Array.isArray(value.wildcards)) {
                    paths.push({
                        path,
                        name: key.replace(/_/g, ' '),
                        topLevel: path.split('/')[0]
                    });
                } else if (value && typeof value === 'object' && !Array.isArray(value)) {
                    traverse(value, path);
                }
            }
        };
        traverse(this.state?.wildcards || {}, '');
        return paths;
    },

    buildPathMap(selectedPaths: string[]): Record<string, string> {
        const map: Record<string, string> = {};
        const usedNames = new Set<string>();

        selectedPaths.forEach(path => {
            const parts = path.split('/');
            let leafName = parts[parts.length - 1] || path;
            if (usedNames.has(leafName) && parts.length > 1) {
                leafName = `${parts[parts.length - 2]}_${leafName}`;
            }
            usedNames.add(leafName);
            map[leafName] = path;
        });
        return map;
    },

    loadCategoryTags(): void {
        try {
            const saved = localStorage.getItem('wildcardsTags');
            if (saved) {
                const data = JSON.parse(saved);
                this.categoryTags = data.tags || {};
                this.tagVersion = data.version || 0;
            }
        } catch (e) {
            console.error('Failed to load category tags:', e);
            this.categoryTags = {};
            this.tagVersion = 0;
        }
    },

    saveCategoryTags(): void {
        try {
            localStorage.setItem('wildcardsTags', JSON.stringify({
                tags: this.categoryTags,
                version: this.tagVersion
            }));
        } catch (e) {
            console.error('Failed to save category tags:', e);
        }
    },

    getNodeIdByPath(path: string): string | undefined {
        const obj = this.getObjectByPath(path);
        return obj?._id;
    },

    getPathByNodeId(nodeId: string): string | undefined {
        const search = (obj: Record<string, any>, currentPath: string): string | undefined => {
            for (const [key, value] of Object.entries(obj)) {
                if (RESERVED_KEYS.has(key)) continue;
                const path = currentPath ? `${currentPath}/${key}` : key;
                if (value?._id === nodeId) return path;
                if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
                    const found = search(value, path);
                    if (found) return found;
                }
            }
            return undefined;
        };
        return search(this.state?.wildcards || {}, '');
    },

    ensureNodeIds(): boolean {
        let modified = false;
        const traverse = (obj: Record<string, any>) => {
            for (const [key, value] of Object.entries(obj)) {
                if (RESERVED_KEYS.has(key)) continue;
                if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
                    if (!value._id) {
                        value._id = generateNodeId();
                        modified = true;
                    }
                    traverse(value);
                }
            }
        };
        traverse(this._rawData.wildcards);
        if (modified) {
            this._saveToLocalStorage();
        }
        return modified;
    },

    areTagsOutdated(): boolean {
        const savedVersion = this.categoryTags._lastAnalyzedVersion;
        return savedVersion === undefined || savedVersion < this.tagVersion;
    },

    getTagByNodeId(nodeId: string): CategoryTag | undefined {
        return this.categoryTags[nodeId];
    },

    setTag(nodeId: string, tag: CategoryTag): void {
        this.categoryTags[nodeId] = {
            ...tag,
            updatedAt: Date.now()
        };
        this.saveCategoryTags();
    },

    markTagsAnalyzed(): void {
        this.categoryTags._lastAnalyzedVersion = this.tagVersion;
        this.saveCategoryTags();
    },

    applyHeuristicTag(path: string): { role: string; type: string; confidence: number } | null {
        const pathLower = path.toLowerCase().replace(/_/g, ' ');
        for (const rule of HEURISTIC_RULES) {
            if (rule.pattern.test(pathLower)) {
                return {
                    role: rule.role,
                    type: rule.type || 'General',
                    confidence: 0.9
                };
            }
        }
        return null;
    },

    applyHeuristicTags(): { tagged: number; unknown: Array<{ nodeId: string; path: string }> } {
        const paths = this.getAllWildcardPaths();
        let tagged = 0;
        const unknown: Array<{ nodeId: string; path: string }> = [];

        for (const { path } of paths) {
            const nodeId = this.getNodeIdByPath(path);
            if (!nodeId) continue;

            const existing = this.categoryTags[nodeId];
            if (existing && existing.source === 'user') continue;

            const heuristicTag = this.applyHeuristicTag(path);
            if (heuristicTag) {
                this.categoryTags[nodeId] = {
                    ...heuristicTag,
                    source: 'heuristic',
                    updatedAt: Date.now()
                };
                tagged++;
            } else {
                unknown.push({ nodeId, path });
            }
        }

        this.saveCategoryTags();
        return { tagged, unknown };
    },

    async analyzeAllCategories(
        onProgress?: (info: { stage: string; current: number; total: number }) => void
    ): Promise<{ heuristicCount: number; llmCount: number; totalCategories: number }> {
        this.ensureNodeIds();

        onProgress?.({ stage: 'heuristics', current: 0, total: 1 });
        const { tagged: heuristicCount, unknown } = this.applyHeuristicTags();
        onProgress?.({ stage: 'heuristics', current: 1, total: 1 });

        let llmCount = 0;
        if (unknown.length > 0) {
            try {
                const { Api } = await import('./api.js');
                onProgress?.({ stage: 'llm', current: 0, total: unknown.length });

                const llmTags = await Api.analyzeCategories(unknown, (progress: { processed: number }) => {
                    onProgress?.({ stage: 'llm', current: progress.processed, total: unknown.length });
                });

                for (const [nodeId, tag] of Object.entries<any>(llmTags)) {
                    if (tag && VALID_ROLES.has(tag.role)) {
                        this.categoryTags[nodeId] = {
                            role: tag.role,
                            type: tag.type || 'General',
                            confidence: tag.confidence || 0.7,
                            source: 'llm',
                            updatedAt: Date.now()
                        };
                        llmCount++;
                    }
                }
                this.saveCategoryTags();
            } catch (error) {
                console.error('LLM analysis failed:', error);
            }
        }

        this.markTagsAnalyzed();
        const totalCategories = this.getAllWildcardPaths().length;
        return { heuristicCount, llmCount, totalCategories };
    },

    buildRoleIndex(): Record<string, Array<{ nodeId: string; path: string; type: string }>> {
        const index: Record<string, Array<{ nodeId: string; path: string; type: string }>> = {};
        for (const role of VALID_ROLES) {
            index[role] = [];
        }

        const paths = this.getAllWildcardPaths();
        for (const { path } of paths) {
            const nodeId = this.getNodeIdByPath(path);
            if (!nodeId) continue;

            const tag = this.categoryTags[nodeId];
            if (tag && tag.role && index[tag.role]) {
                index[tag.role].push({
                    nodeId,
                    path,
                    type: tag.type || 'General'
                });
            }
        }

        return index;
    }
};
