import YAML from 'yaml';
import JSZip from 'jszip';
import { State } from '../state.js';
import { UI } from '../ui.js';
import { Config, saveConfig, exportConfigForDebug } from '../config.js';
import { isValidHttpUrl } from '../api/providers.js';
import { clearKeyFromDB } from '../crypto.js';

const VALID_ENDPOINTS = new Set(['gemini', 'openrouter', 'groq', 'custom']);

const UNSAFE_MERGE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const YAML_RESERVED_SCALARS = /^(?:true|false|yes|no|on|off|null|~|[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?|0x[\da-fA-F]+|0o[0-7]+|\.inf|-\.inf|\.nan)$/i;
const YAML_NEEDS_QUOTE = /^[\s!&*?|>'"%@`,-]|[:#\[\]{}]|\s$|[\r\n\t]/;

export const ImportExport = {
    _downloadFile(content: string, filename: string, mimeType: string): void {
        const blob = new Blob([content], { type: mimeType });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        a.click();
        URL.revokeObjectURL(url);
    },

    _formatYamlScalar(val: unknown): string {
        const str = String(val ?? '');
        if (str === '' || YAML_RESERVED_SCALARS.test(str) || YAML_NEEDS_QUOTE.test(str)) {
            return JSON.stringify(str);
        }
        return str;
    },

    _formatInstructionComment(instruction: unknown): string {
        if (!instruction) return '';
        const clean = String(instruction).replace(/[\r\n]+/g, ' ').trim();
        return clean ? ` # instruction: ${clean}` : '';
    },

    _buildExportYaml(data: Record<string, any>, indent = 0): string {
        const spaces = '  '.repeat(indent);
        let yaml = '';

        for (const [key, value] of Object.entries(data)) {
            if (key === 'instruction' || key === '_id') continue;

            if (value && typeof value === 'object' && !Array.isArray(value)) {
                const formattedKey = this._formatYamlScalar(key);
                const comment = this._formatInstructionComment(value.instruction);
                if (Array.isArray(value.wildcards)) {
                    yaml += `${spaces}${formattedKey}:${comment}\n`;
                    for (const wildcard of value.wildcards) {
                        yaml += `${spaces}  - ${this._formatYamlScalar(wildcard)}\n`;
                    }
                } else {
                    yaml += `${spaces}${formattedKey}:${comment}\n`;
                    yaml += this._buildExportYaml(value, indent + 1);
                }
            }
        }

        return yaml;
    },

    async handleExportYAML(): Promise<void> {
        try {
            State.flushState();
            const yamlContent = this._buildExportYaml(State.state.wildcards);
            this._downloadFile(yamlContent, 'wildcards.yaml', 'application/x-yaml');
            UI.showToast('YAML exported successfully', 'success');
        } catch (e) {
            console.error('Export YAML failed:', e);
            UI.showToast('Export failed', 'error');
        }
    },

    _sanitizeZipSegment(segment: string): string {
        const noControl = Array.from(String(segment || ''))
            .filter(ch => ch.charCodeAt(0) >= 32)
            .join('');
        const cleaned = noControl
            .replace(/[\\/]+/g, '_')
            .replace(/^\.+$/, '_')
            .replace(/\.\./g, '_')
            .replace(/[<>:"|?*]/g, '_')
            .trim();
        return cleaned || 'untitled';
    },

    async handleExportZIP(): Promise<void> {
        try {
            State.flushState();
            const ZipCtor = (typeof window !== 'undefined' && window.JSZip) || JSZip;
            const zip = new ZipCtor();
            const wildcards = State.state.wildcards;

            const addToZip = (data: Record<string, any>, prefix = '') => {
                if (data.wildcards && Array.isArray(data.wildcards)) {
                    const content = data.wildcards.join('\n');
                    zip.file(`${prefix || 'root'}.txt`, content);
                }
                Object.keys(data)
                    .filter(k => k !== 'instruction' && k !== 'wildcards' && k !== '_id' && !UNSAFE_MERGE_KEYS.has(k))
                    .forEach(key => {
                        const item = data[key];
                        if (typeof item === 'object' && item !== null) {
                            const safeSegment = this._sanitizeZipSegment(key);
                            addToZip(item, prefix ? `${prefix}/${safeSegment}` : safeSegment);
                        }
                    });
            };

            for (const [key, data] of Object.entries(wildcards)) {
                if (UNSAFE_MERGE_KEYS.has(key)) continue;
                addToZip(data, this._sanitizeZipSegment(key));
            }

            const progressToast = UI.showToast('Generating ZIP: 0%', 'info', 0);
            const messageEl = progressToast.querySelector('.toast-message');

            try {
                const blob = await zip.generateAsync({ type: 'blob' }, (metadata: { percent: number }) => {
                    if (messageEl) {
                        messageEl.textContent = `Generating ZIP: ${metadata.percent.toFixed(0)}%`;
                    }
                });

                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = 'wildcard_collection.zip';
                a.click();
                URL.revokeObjectURL(url);
                UI.showToast('ZIP exported successfully', 'success');
            } finally {
                progressToast.remove();
            }
        } catch (e) {
            console.error('Export ZIP failed:', e);
            UI.showToast('Export failed', 'error');
        }
    },

    handleExportSettings(): void {
        try {
            const settings = {
                _comment: 'User settings for Wildcards Generator',
                apiEndpoint: Config.API_ENDPOINT,
                modelNameGemini: Config.MODEL_NAME_GEMINI,
                modelNameOpenrouter: Config.MODEL_NAME_OPENROUTER,
                modelNameGroq: Config.MODEL_NAME_GROQ,
                modelNameCustom: Config.MODEL_NAME_CUSTOM,
                apiUrlCustom: Config.API_URL_CUSTOM,
                historyLimit: Config.HISTORY_LIMIT,
                searchDebounceDelay: Config.SEARCH_DEBOUNCE_DELAY
            };
            const jsonContent = JSON.stringify(settings, null, 2);
            this._downloadFile(jsonContent, 'settings.json', 'application/json');
            UI.showToast('Settings exported successfully', 'success');
        } catch (e) {
            console.error('Export Settings failed:', e);
            UI.showToast('Export failed', 'error');
        }
    },

    handleExportDebugConfig(): void {
        try {
            const jsonContent = exportConfigForDebug();
            this._downloadFile(jsonContent, 'debug-config.json', 'application/json');
            UI.showToast('Debug config exported successfully', 'success');
        } catch (e) {
            console.error('Export Debug Config failed:', e);
            UI.showToast('Export failed', 'error');
        }
    },

    async processImportFiles(files: FileList | File[] | null): Promise<void> {
        if (!files || files.length === 0) return;

        const maxSize = 1024 * 1024;
        let totalSize = 0;
        for (let i = 0; i < files.length; i++) {
            totalSize += files[i].size;
        }

        if (totalSize > maxSize) {
            const sizeInMB = (totalSize / maxSize).toFixed(2);
            const confirmed = await UI.showConfirmDialog(
                'Large Files Warning',
                `The selected files total ${sizeInMB} MB. Importing them may take a long time or cause the browser to freeze. Do you want to continue?`,
                { confirmText: 'Continue', cancelText: 'Cancel', danger: true }
            );
            if (!confirmed) return;
        }

        const combinedProcessedData: Record<string, any> = {};
        const combinedSimpleParsed: Record<string, any> = {};
        let validFilesCount = 0;

        try {
            const filePromises: Array<Promise<string | null>> = [];
            for (let i = 0; i < files.length; i++) {
                filePromises.push(files[i].text().catch(e => {
                    console.error(`Failed to read file ${files[i].name}:`, e);
                    return null;
                }));
            }
            const fileTexts = await Promise.all(filePromises);

            for (let i = 0; i < files.length; i++) {
                const file = files[i];
                try {
                    const text = fileTexts[i];
                    if (text === null) {
                        throw new Error('File reading failed');
                    }

                    const doc = YAML.parseDocument(text);
                    if (doc.errors && doc.errors.length > 0) {
                        console.error(`YAML Parse Errors in ${file.name}:`, doc.errors);
                        throw new Error('YAML parsing failed');
                    }

                    let processedData = State.processYamlNode(doc.contents);
                    const simpleParsed = doc.toJS();

                    this._validateImportSchema(simpleParsed);

                    if (simpleParsed && simpleParsed.wildcards && typeof simpleParsed.wildcards === 'object') {
                        const firstKey = Object.keys(simpleParsed.wildcards)[0];
                        if (
                            firstKey &&
                            !UNSAFE_MERGE_KEYS.has(firstKey) &&
                            simpleParsed.wildcards[firstKey] &&
                            (simpleParsed.wildcards[firstKey].instruction !== undefined ||
                                simpleParsed.wildcards[firstKey].wildcards !== undefined)
                        ) {
                            const wrappedSafe: Record<string, any> = {};
                            this._deepMerge(wrappedSafe, simpleParsed.wildcards);
                            processedData = wrappedSafe;
                        } else if (processedData && typeof processedData.wildcards === 'object' && !Array.isArray(processedData.wildcards)) {
                            processedData = processedData.wildcards;
                        }
                    }

                    if (!processedData || typeof processedData !== 'object') {
                        throw new Error('Invalid YAML structure');
                    }

                    this._deepMerge(combinedProcessedData, processedData);
                    if (typeof simpleParsed?.systemPrompt === 'string') {
                        combinedSimpleParsed.systemPrompt = simpleParsed.systemPrompt;
                    }
                    if (typeof simpleParsed?.suggestItemPrompt === 'string') {
                        combinedSimpleParsed.suggestItemPrompt = simpleParsed.suggestItemPrompt;
                    }

                    validFilesCount++;
                } catch (err) {
                    const msg = err instanceof Error ? err.message : String(err);
                    console.error(`Import YAML failed for ${file.name}:`, err);
                    UI.showToast(`Import failed for ${file.name}: ${msg}`, 'error');
                }
            }

            if (validFilesCount === 0) return;

            const displayFilename = files.length === 1 ? files[0].name : `${validFilesCount} files`;
            const hasExisting = Object.keys(State.state.wildcards).length > 0;

            if (hasExisting) {
                UI.showNotification(`How would you like to import ${displayFilename}?`, false, null, false, [
                    {
                        text: 'Replace All',
                        class: 'bg-red-600 hover:bg-red-700 text-white font-bold py-2 px-4 rounded',
                        onClick: () => {
                            UI.elements.dialog.close();
                            this._applyProcessedData(combinedProcessedData, combinedSimpleParsed, displayFilename, 'replaced');
                        }
                    },
                    {
                        text: 'Merge',
                        class: 'bg-green-600 hover:bg-green-700 text-white font-bold py-2 px-4 rounded',
                        onClick: () => {
                            UI.elements.dialog.close();
                            this._mergeProcessedData(combinedProcessedData, combinedSimpleParsed, displayFilename);
                        }
                    },
                    {
                        text: 'Cancel',
                        class: 'bg-gray-600 hover:bg-gray-700 text-white font-bold py-2 px-4 rounded',
                        onClick: () => UI.elements.dialog.close()
                    }
                ]);
            } else {
                this._applyProcessedData(combinedProcessedData, combinedSimpleParsed, displayFilename, 'imported');
            }
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            console.error('Import process failed:', err);
            UI.showToast(`Import process failed: ${msg}`, 'error');
        }
    },

    _validateImportSchema(parsedData: any): boolean {
        if (!parsedData || typeof parsedData !== 'object') {
            throw new Error('Root must be an object');
        }

        if ('wildcards' in parsedData) {
            if (typeof parsedData.wildcards !== 'object' || parsedData.wildcards === null || Array.isArray(parsedData.wildcards)) {
                throw new Error('The "wildcards" property must be an object of categories');
            }
            for (const category of Object.keys(parsedData.wildcards)) {
                if (UNSAFE_MERGE_KEYS.has(category)) continue;
                const val = parsedData.wildcards[category];
                if (!Array.isArray(val) && (typeof val !== 'object' || val === null)) {
                    throw new Error(`Category "${category}" must be an array of strings or an object with wildcards property`);
                }
            }
        } else {
            for (const category of Object.keys(parsedData)) {
                if (UNSAFE_MERGE_KEYS.has(category)) continue;
                const val = parsedData[category];
                if (!Array.isArray(val) && (typeof val !== 'object' || val === null)) {
                    throw new Error(`Invalid category "${category}": must be an array or object`);
                }
            }
        }
        return true;
    },

    handleImportYAML(): void {
        const input = document.createElement('input');
        input.type = 'file';
        input.multiple = true;
        input.accept = '.yaml,.yml';
        input.title = 'Select YAML files to import wildcards';
        input.onchange = async (e) => {
            const files = (e.target as HTMLInputElement).files;
            await this.processImportFiles(files);
        };
        input.click();
    },

    _deepMerge(target: Record<string, any>, source: Record<string, any>): void {
        if (!source || typeof source !== 'object') return;
        for (const key of Object.keys(source)) {
            if (UNSAFE_MERGE_KEYS.has(key)) continue;
            if (!Object.prototype.hasOwnProperty.call(source, key)) continue;
            const sourceVal = source[key];
            if (sourceVal && typeof sourceVal === 'object' && !Array.isArray(sourceVal)) {
                if (
                    !Object.prototype.hasOwnProperty.call(target, key) ||
                    typeof target[key] !== 'object' ||
                    target[key] === null ||
                    Array.isArray(target[key])
                ) {
                    target[key] = {};
                }
                this._deepMerge(target[key], sourceVal);
            } else if (Array.isArray(sourceVal) && Array.isArray(target[key])) {
                target[key] = [...new Set([...target[key], ...sourceVal])];
            } else {
                target[key] = sourceVal;
            }
        }
    },

    _mergeProcessedData(processedData: Record<string, any>, simpleParsed: Record<string, any>, filename: string): void {
        State.saveStateToHistory();
        this._deepMerge(State.state.wildcards, processedData);
        if (simpleParsed && simpleParsed.systemPrompt) State.state.systemPrompt = simpleParsed.systemPrompt;
        if (simpleParsed && simpleParsed.suggestItemPrompt) State.state.suggestItemPrompt = simpleParsed.suggestItemPrompt;
        UI.renderAll();
        UI.showToast(`Merged ${filename}`, 'success');
    },

    _applyProcessedData(
        processedData: Record<string, any>,
        simpleParsed: Record<string, any>,
        filename: string,
        action: string
    ): void {
        State.saveStateToHistory();
        State.state.wildcards = processedData;
        if (simpleParsed && simpleParsed.systemPrompt) State.state.systemPrompt = simpleParsed.systemPrompt;
        if (simpleParsed && simpleParsed.suggestItemPrompt) State.state.suggestItemPrompt = simpleParsed.suggestItemPrompt;
        UI.renderAll();
        UI.showToast(`Imported ${filename} (${action})`, 'success');
    },

    async handleLoadSettings(e: Event): Promise<void> {
        const input = e.target as HTMLInputElement;
        const file = input.files?.[0];
        if (!file) return;

        try {
            const text = await file.text();
            const config = JSON.parse(text);

            if (typeof config.apiEndpoint === 'string' && VALID_ENDPOINTS.has(config.apiEndpoint)) {
                Config.API_ENDPOINT = config.apiEndpoint;
            }
            if (typeof config.modelNameGemini === 'string') Config.MODEL_NAME_GEMINI = config.modelNameGemini;
            if (typeof config.modelNameOpenrouter === 'string') Config.MODEL_NAME_OPENROUTER = config.modelNameOpenrouter;
            if (typeof config.modelNameGroq === 'string') Config.MODEL_NAME_GROQ = config.modelNameGroq;
            if (typeof config.modelNameCustom === 'string') Config.MODEL_NAME_CUSTOM = config.modelNameCustom;
            if (typeof config.apiUrlCustom === 'string') {
                if (!isValidHttpUrl(config.apiUrlCustom)) {
                    throw new Error('apiUrlCustom must use http:// or https://');
                }
                Config.API_URL_CUSTOM = config.apiUrlCustom;
            }
            if (typeof config.historyLimit === 'number' && Number.isFinite(config.historyLimit) && config.historyLimit > 0) {
                Config.HISTORY_LIMIT = config.historyLimit;
            }
            if (typeof config.searchDebounceDelay === 'number' && Number.isFinite(config.searchDebounceDelay) && config.searchDebounceDelay >= 0) {
                Config.SEARCH_DEBOUNCE_DELAY = config.searchDebounceDelay;
            }

            await saveConfig();

            const endpointSelect = document.getElementById('api-endpoint') as HTMLSelectElement | null;
            if (endpointSelect) endpointSelect.value = Config.API_ENDPOINT;
            UI.updateSettingsVisibility(Config.API_ENDPOINT);
            UI.renderApiSettings();

            UI.showNotification('Settings loaded. Reloading page...', false);
            setTimeout(() => window.location.reload(), 1000);
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            console.error('Load Settings failed:', err);
            UI.showToast(`Import failed: ${msg}`, 'error');
        }
        input.value = '';
    },

    handleResetSettings(): void {
        UI.showNotification('Reset all settings and API keys? Wildcard data will stay.', true, async () => {
            localStorage.removeItem(Config.CONFIG_STORAGE_KEY);
            localStorage.removeItem('wildcards_api_key_openrouter');
            localStorage.removeItem('wildcards_api_key_gemini');
            localStorage.removeItem('wildcards_api_key_groq');
            localStorage.removeItem('wildcards_api_key_custom');
            localStorage.removeItem('wildcards_last_api_verify');
            Object.keys(sessionStorage)
                .filter(k => k.startsWith('wildcard'))
                .forEach(k => sessionStorage.removeItem(k));
            Config.GEMINI_API_KEY = '';
            Config.OPENROUTER_API_KEY = '';
            Config.GROQ_API_KEY = '';
            Config.CUSTOM_API_KEY = '';
            try {
                await clearKeyFromDB();
            } catch (e) {
                console.warn('Failed to clear encryption key from IndexedDB:', e);
            }

            UI.showNotification('Settings reset. Reloading...', false);
            setTimeout(() => window.location.reload(), 1000);
        });
    }
};
