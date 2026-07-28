import { State } from './state.js';
import { sanitize, escapeHtml, debounce, truncate } from './utils.js';
import { Config, saveConfig, saveApiKey, getEffectivePrompt, setCustomPrompt, isUsingDefault, resetToDefault } from './config.js';
import { Api } from './api.js';
import { Logger } from './logger.js';

// TODO: Implement virtual scrolling for large wildcard collections (1000+ items)

// TODO: Add skeleton loading states for async operations

export const UI = {
    elements: {},
    _settingsDirty: false, // Track if settings have been modified since dialog opened
    _newlyAdded: new Map(), // Track newly added items by path: Map<string, Set<string>>

    /**
     * Mark items as newly added to highlight them in the UI
     * @param {string} path - The path to the wildcard list
     * @param {string[]} items - The items that were added
     */
    setNewlyAdded(path, items) {
        this._newlyAdded.set(path, new Set(items));
    },

    /**
     * Clear the newly added highlight for a specific path
     * @param {string} path - The path to clear
     */
    clearNewlyAdded(path) {
        if (this._newlyAdded.has(path)) {
            this._newlyAdded.delete(path);
            const el = this.findElement(path);
            if (el) {
                const data = State.getObjectByPath(path);
                if (data) this.updateCardContent(el, data, path);
            }
        }
    },

    init() {
        this.cacheElements();
        this.initResizeObserver();
        this.renderApiSettings(); // Initial render of settings panels
        this.bindGlobalEvents();
    },

    /** @type {ResizeObserver|null} */
    _cardResizeObserver: null,

    initResizeObserver() {
        const debouncedSave = debounce(() => {
            saveConfig();
        }, 1000);

        // Sync initial state of UI with configuration
        document.documentElement.style.setProperty('--card-height', `${Config.CARD_HEIGHT}px`);

        this._cardResizeObserver = new ResizeObserver(entries => {
            // Find the entry that actually changed (usually just one during user resize)
            // But if we sync others, they will also appear in entries.
            for (const entry of entries) {
                const targetHeight = /** @type {HTMLElement} */(entry.target).offsetHeight;

                // If this is a meaningful change from our stored height
                if (Math.abs(targetHeight - Config.CARD_HEIGHT) > 1) {
                    Config.CARD_HEIGHT = targetHeight;
                    debouncedSave();

                    // Sync all boxes to this new height using CSS variables (O(1) DOM updates vs O(N))
                    document.documentElement.style.setProperty('--card-height', `${targetHeight}px`);

                    // Clear inline styles on other containers so CSS variable takes precedence
                    document.querySelectorAll('.chip-container').forEach(el => {
                        if (el !== entry.target) {
                            /** @type {HTMLElement} */(el).style.height = '';
                        }
                    });

                    // Break as we've already synced everything from this one change
                    break;
                }
            }
        });
    },

    cacheElements() {
        this.elements = {
            container: document.getElementById('wildcard-container'),
            toastContainer: document.getElementById('toast-container'),
            dialog: document.getElementById('notification-dialog'),
            dialogMessage: document.getElementById('notification-message'),
            dialogConfirmButtons: document.getElementById('confirmation-buttons'),
            dialogConfirm: document.getElementById('confirm-btn'),
            dialogCancel: document.getElementById('cancel-btn'),
            dialogClose: document.getElementById('notification-close'),
            breadcrumbs: document.getElementById('breadcrumbs-container'),
            statsBar: document.getElementById('stats-bar'),
            // Settings Modal
            settingsDialog: document.getElementById('settings-dialog'),
            settingsBtn: document.getElementById('settings-btn'),
            settingsCloseBtn: document.getElementById('settings-close-btn'),
            // Overflow Menu
            overflowMenuBtn: document.getElementById('overflow-menu-btn'),
            overflowMenuDropdown: document.getElementById('overflow-menu-dropdown'),
            // Search
            search: document.getElementById('search-wildcards'),
            searchClearBtn: document.getElementById('search-clear-btn'),
            searchResultsCount: document.getElementById('search-results-count'),
            // Guidance Dialog
            guidanceDialog: document.getElementById('guidance-dialog'),
            guidanceInput: document.getElementById('guidance-input'),
            guidanceCount: document.getElementById('guidance-count'),
            guidanceConfirmBtn: document.getElementById('guidance-confirm-btn'),
            guidanceCancelBtn: document.getElementById('guidance-cancel-btn'),
            guidanceCloseBtn: document.getElementById('guidance-close-btn'),
            guidanceDontShowAgain: document.getElementById('guidance-dont-show-again'),
        };

        // Accessibility improvements
        if (this.elements.searchResultsCount) {
            this.elements.searchResultsCount.setAttribute('aria-live', 'polite');
            this.elements.searchResultsCount.setAttribute('aria-atomic', 'true');
        }
        if (this.elements.statsBar) {
            this.elements.statsBar.setAttribute('aria-live', 'polite');
            this.elements.statsBar.setAttribute('aria-atomic', 'true');
        }

        // Search Handlers
        if (this.elements.search) {
            // Create debounced search handler
            let searchTimeout = null;
            this.elements.search.addEventListener('input', (e) => {
                const val = e.target.value;
                if (this.elements.searchClearBtn) {
                    if (val && val.length > 0) this.elements.searchClearBtn.classList.remove('hidden');
                    else this.elements.searchClearBtn.classList.add('hidden');
                }
                // Debounced search execution
                clearTimeout(searchTimeout);
                searchTimeout = setTimeout(() => {
                    this.handleSearch(val);
                }, 700);
            });
        }
        if (this.elements.searchClearBtn) {
            this.elements.searchClearBtn.addEventListener('click', () => {
                // TODO: Add search history feature (recent searches dropdown)
                // TODO: Implement advanced search syntax (e.g., "tag:subject", "in:category")
                this.elements.search.value = '';
                this.elements.searchClearBtn.classList.add('hidden');
                this.elements.search.focus();
                // Trigger input event to update search results (handled in main.js/app.js)
                this.elements.search.dispatchEvent(new Event('input', { bubbles: true }));
            });
        }

        // Settings Modal Handlers
        this.elements.settingsBtn?.addEventListener('click', () => {
            this._settingsDirty = false; // Reset dirty state on open
            this.elements.settingsDialog?.showModal();
        });

        // Helper to request closing settings with confirmation if dirty
        const requestCloseSettings = () => {
            if (this._settingsDirty) {
                this.showNotification('You have unsaved changes.', true, null, false, [
                    {
                        text: 'Save & Close',
                        class: 'bg-green-600 hover:bg-green-700 text-white font-bold py-2 px-4 rounded',
                        onClick: () => {
                            this.saveAllSettings();
                            this._settingsDirty = false;
                            this.elements.settingsDialog?.close();
                            this.elements.dialog.close();
                        }
                    },
                    {
                        text: 'Discard Changes',
                        class: 'bg-red-600 hover:bg-red-700 text-white font-bold py-2 px-4 rounded',
                        onClick: () => {
                            this._settingsDirty = false;
                            this.elements.settingsDialog?.close();
                            this.elements.dialog.close();
                        }
                    },
                    {
                        text: 'Cancel',
                        class: 'bg-gray-600 hover:bg-gray-700 text-white font-bold py-2 px-4 rounded',
                        onClick: () => {
                            this.elements.dialog.close();
                        }
                    }
                ]);
            } else {
                this.elements.settingsDialog?.close();
            }
        };

        this.elements.settingsCloseBtn?.addEventListener('click', requestCloseSettings);

        this.elements.settingsDialog?.addEventListener('click', (e) => {
            if (e.target === this.elements.settingsDialog) {
                requestCloseSettings();
            }
        });

        // Handle Escape key - prevent default close behavior if dirty
        this.elements.settingsDialog?.addEventListener('cancel', (e) => {
            if (this._settingsDirty) {
                e.preventDefault();
                requestCloseSettings();
            }
        });

        // Track changes in settings inputs to mark as dirty
        this.elements.settingsDialog?.addEventListener('input', (e) => {
            if (e.target.matches('input, textarea, select')) {
                this._settingsDirty = true;
            }
        });

        // Overflow Menu Handlers
        if (this.elements.overflowMenuBtn && this.elements.overflowMenuDropdown) {
            this.elements.overflowMenuBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                this.elements.overflowMenuDropdown.classList.toggle('hidden');
            });
            document.addEventListener('click', (e) => {
                if (!this.elements.overflowMenuBtn.contains(e.target) && !this.elements.overflowMenuDropdown.contains(e.target)) {
                    this.elements.overflowMenuDropdown.classList.add('hidden');
                }
            });
            this.elements.overflowMenuDropdown.addEventListener('click', () => {
                this.elements.overflowMenuDropdown.classList.add('hidden');
            });
        }

        // Settings Tab Switching
        const settingsTabs = document.querySelectorAll('.settings-tab');
        const settingsTabContents = document.querySelectorAll('.settings-tab-content');

        settingsTabs.forEach(tab => {
            tab.addEventListener('click', () => {
                const tabId = /** @type {HTMLElement} */ (tab).dataset.tab;

                // Update tab buttons
                settingsTabs.forEach(t => t.classList.remove('active'));
                tab.classList.add('active');

                // Update tab contents
                settingsTabContents.forEach(content => {
                    if (content.id === `settings-tab-${tabId}`) {
                        content.classList.remove('hidden');
                    } else {
                        content.classList.add('hidden');
                    }
                });

                // Trigger tab-specific renders
                if (tabId === 'logs') this.renderLogs();
            });
        });

        // Settings Search Filter
        const settingsSearchInput = document.getElementById('settings-search-input');
        if (settingsSearchInput) {
            settingsSearchInput.addEventListener('input', (e) => {
                const query = /** @type {HTMLInputElement} */ (e.target).value.toLowerCase().trim();
                this.filterSettings(query);
            });
        }

        // Display & UI Settings Handlers
        // Preferred View
        document.getElementById('config-preferred-view')?.addEventListener('change', (e) => {
            Config.PREFERRED_VIEW = /** @type {HTMLSelectElement} */ (e.target).value;
            saveConfig();
        });

        // Theme Toggle (in settings)
        document.getElementById('config-theme-toggle')?.addEventListener('click', () => {
            const html = document.documentElement;
            const isLight = html.classList.contains('light');
            const newTheme = isLight ? 'dark' : 'light';
            html.classList.toggle('light', !isLight);
            localStorage.setItem('wildcards-theme', newTheme);
            this.updateThemeToggleUI();
        });



        // Auto-Save Interval
        document.getElementById('config-auto-save')?.addEventListener('change', (e) => {
            const val = parseInt(/** @type {HTMLInputElement} */(e.target).value) || 0;
            Config.AUTO_SAVE_INTERVAL = val;
            saveConfig();
            this.setupAutoSave(val);
        });

        // History Limit
        document.getElementById('config-history-limit')?.addEventListener('change', (e) => {
            const val = parseInt(/** @type {HTMLInputElement} */(e.target).value);
            if (!isNaN(val) && val > 0) {
                Config.HISTORY_LIMIT = val;
                saveConfig();
            }
        });

        // Search Debounce
        document.getElementById('config-search-debounce')?.addEventListener('change', (e) => {
            const val = parseInt(/** @type {HTMLInputElement} */(e.target).value);
            if (!isNaN(val) && val >= 0) {
                Config.SEARCH_DEBOUNCE_DELAY = val;
                saveConfig();
            }
        });

        // Storage Profiles
        this.initStorageProfiles();
    },

    bindGlobalEvents() {
        State.events.addEventListener('state-updated', (e) => this.handleStateUpdate(e));
        State.events.addEventListener('state-reset', () => this.renderAll());
        State.events.addEventListener('state-patch', (e) => this.handleStatePatch(/** @type {CustomEvent} */(e).detail));
        State.events.addEventListener('notification', (e) => this.showNotification(/** @type {CustomEvent} */(e).detail));

        // Listen for new custom events for focus/navigation
        document.addEventListener('request-focus-path', (e) => this.focusPath(/** @type {CustomEvent} */(e).detail.path));

        // Prompt change handlers - save custom prompts via config
        document.getElementById('global-prompt')?.addEventListener('input', (e) => {
            setCustomPrompt('system', /** @type {HTMLTextAreaElement} */(e.target).value);
            this.updatePromptStatusBadge('global-prompt', 'CUSTOM_SYSTEM_PROMPT');
        });
        document.getElementById('suggestion-prompt')?.addEventListener('input', (e) => {
            setCustomPrompt('suggest', /** @type {HTMLTextAreaElement} */(e.target).value);
            this.updatePromptStatusBadge('suggestion-prompt', 'CUSTOM_SUGGEST_PROMPT');
        });
        document.getElementById('template-prompt')?.addEventListener('input', (e) => {
            setCustomPrompt('template', /** @type {HTMLTextAreaElement} */(e.target).value);
            this.updatePromptStatusBadge('template-prompt', 'CUSTOM_TEMPLATE_PROMPT');
        });

        // API endpoint change handler - persist selection
        document.getElementById('api-endpoint')?.addEventListener('change', (e) => {
            const provider = /** @type {HTMLSelectElement} */ (e.target).value;
            Config.API_ENDPOINT = provider;
            saveConfig(); // Persist provider selection
            this.updateSettingsVisibility(provider);
        });
        // Advanced Configuration Handlers - Mindmap Font Sizes


        // Layout settings (compact mode, animations, default wildcards visible, hybrid engine)
        const layoutInputs = {
            'config-compact-mode': 'COMPACT_CARD_MODE',
            'config-default-wildcards-visible': 'DEFAULT_WILDCARDS_VISIBLE',
            'config-enable-animations': 'ENABLE_ANIMATIONS',
            'config-use-hybrid-engine': 'USE_HYBRID_ENGINE',
            'config-show-guidance-step': 'SHOW_GUIDANCE_STEP'
        };

        Object.entries(layoutInputs).forEach(([id, configKey]) => {
            const el = document.getElementById(id);
            if (el) {
                el.addEventListener('change', (e) => {
                    Config[configKey] = /** @type {HTMLInputElement} */ (e.target).checked;
                    saveConfig();
                    if (configKey === 'COMPACT_CARD_MODE') document.body.classList.toggle('compact-cards', Config.COMPACT_CARD_MODE);
                    if (configKey === 'ENABLE_ANIMATIONS') document.body.classList.toggle('reduce-motion', !Config.ENABLE_ANIMATIONS);
                });
            }
        });

        // Mindmap Font Size Inputs
        const mindmapInputs = [
            { id: 'config-mindmap-category-size', key: 'MINDMAP_FONT_SIZE_CATEGORY', var: '--mindmap-font-size-category' },
            { id: 'config-mindmap-list-size', key: 'MINDMAP_FONT_SIZE_LIST', var: '--mindmap-font-size-list' },
            { id: 'config-mindmap-wildcard-size', key: 'MINDMAP_FONT_SIZE_WILDCARD', var: '--mindmap-font-size-wildcard' }
        ];

        mindmapInputs.forEach(item => {
            const el = document.getElementById(item.id);
            if (el) {
                el.addEventListener('change', (e) => {
                    const val = parseInt(/** @type {HTMLInputElement} */(e.target).value, 10);
                    if (!isNaN(val)) {
                        Config[item.key] = val;
                        document.documentElement.style.setProperty(item.var, `${val}px`);
                        saveConfig();

                        // Refresh mindmap if active to update layout calculations
                        // @ts-ignore
                        if (document.body.classList.contains('view-mindmap') && window.Mindmap) {
                            // @ts-ignore
                            window.Mindmap.refresh();
                        }
                    }
                });
            }
        });

        // Debug Logs Handlers
        this.setupLogListeners();

        // Event delegation for copy buttons in logs
        document.getElementById('api-logs-container')?.addEventListener('click', async (e) => {
            const target = /** @type {HTMLElement} */ (e.target);
            const copyBtn = target.closest('.copy-log-resp-btn');
            if (copyBtn) {
                const logId = copyBtn.getAttribute('data-id');
                const log = Api.getLogs().find(l => l.id === logId);
                if (log && log.response) {
                    try {
                        const textToCopy = typeof log.response === 'string' ? log.response : JSON.stringify(log.response, null, 2);
                        await navigator.clipboard.writeText(textToCopy);

                        // Visual feedback
                        const originalText = copyBtn.innerHTML;
                        copyBtn.innerHTML = '✅ Copied!';
                        copyBtn.classList.remove('bg-indigo-900/40', 'text-indigo-300');
                        copyBtn.classList.add('bg-green-900/40', 'text-green-400');

                        setTimeout(() => {
                            copyBtn.innerHTML = originalText;
                            copyBtn.classList.add('bg-indigo-900/40', 'text-indigo-300');
                            copyBtn.classList.remove('bg-green-900/40', 'text-green-400');
                        }, 2000);
                    } catch (err) {
                        console.error('Failed to copy log:', err);
                        UI.showToast('Failed to copy to clipboard', 'error');
                    }
                }
            }
        });
    },

    sortKeys(keys, parentPath) {
        const pinned = State.state.pinnedCategories || [];
        return keys.sort((a, b) => {
            const pathA = parentPath ? `${parentPath}/${a}` : a;
            const pathB = parentPath ? `${parentPath}/${b}` : b;
            const isPinnedA = pinned.includes(pathA);
            const isPinnedB = pinned.includes(pathB);

            if (isPinnedA && !isPinnedB) return -1;
            if (!isPinnedA && isPinnedB) return 1;
            return String(a).localeCompare(String(b));
        });
    },

    renderAll() {
        const startTime = performance.now();
        // TODO: Implement incremental rendering with requestIdleCallback for large datasets
        // TODO: Consider using DocumentFragment pooling for memory efficiency
        const wildcards = State.state.wildcards;

        // Populate prompts from State
        /** @type {HTMLTextAreaElement|null} */
        // @ts-ignore
        const globalPrompt = document.getElementById('global-prompt');
        /** @type {HTMLTextAreaElement|null} */
        // @ts-ignore
        const suggestionPrompt = /** @type {HTMLTextAreaElement} */ (document.getElementById('suggestion-prompt'));
        /** @type {HTMLTextAreaElement|null} */
        // @ts-ignore
        const templatePrompt = document.getElementById('template-prompt');
        /** @type {HTMLSelectElement|null} */
        // @ts-ignore
        const apiEndpoint = document.getElementById('api-endpoint');

        if (globalPrompt) {
            globalPrompt.value = getEffectivePrompt('system');
            this.updatePromptStatusBadge('global-prompt', 'CUSTOM_SYSTEM_PROMPT');
        }
        if (suggestionPrompt) {
            suggestionPrompt.value = getEffectivePrompt('suggest');
            this.updatePromptStatusBadge('suggestion-prompt', 'CUSTOM_SUGGEST_PROMPT');
        }
        if (templatePrompt) {
            templatePrompt.value = getEffectivePrompt('template');
            this.updatePromptStatusBadge('template-prompt', 'CUSTOM_TEMPLATE_PROMPT');
        }
        if (apiEndpoint) {
            apiEndpoint.value = Config.API_ENDPOINT || 'openrouter';
            this.updateSettingsVisibility(apiEndpoint.value);
        }

        this.renderAdvancedSettings();

        // Auto-populate Auto-Delete input
        const autoDel = document.getElementById('config-log-auto-delete');
        if (autoDel) {
            // @ts-ignore
            autoDel.value = Config.LOG_AUTO_DELETE_DAYS || 0;
        }

        // Efficient full render
        this.elements.container.innerHTML = '';

        const fragment = document.createDocumentFragment();

        // Sort keys
        let keys = Object.keys(wildcards);
        keys = this.sortKeys(keys, '');

        keys.forEach((key, index) => {
            const data = wildcards[key];
            const el = this.createCategoryElement(key, data, 0, key, index);
            fragment.appendChild(el);
        });

        fragment.appendChild(this.createPlaceholderCategory());
        this.elements.container.appendChild(fragment);

        this.updateStats();

        const endTime = performance.now();
        console.debug(`[UI] renderAll completed in ${(endTime - startTime).toFixed(2)}ms`);
    },

    setupLogListeners() {
        document.getElementById('refresh-logs-btn')?.addEventListener('click', () => this.renderLogs());

        document.getElementById('clear-logs-btn')?.addEventListener('click', async () => {
            if (confirm('Are you sure you want to clear ALL logs? This cannot be undone.')) {
                await Logger.clear();
                this.renderLogs();
                this.showToast('Logs cleared successfully', 'success');
            }
        });

        document.getElementById('export-logs-btn')?.addEventListener('click', () => this.handleExportLogs());

        document.getElementById('import-logs-btn')?.addEventListener('click', () => {
            // Create a hidden file input if not exists
            let input = /** @type {HTMLInputElement} */ (document.getElementById('logs-file-input'));
            if (!input) {
                input = document.createElement('input');
                input.id = 'logs-file-input';
                input.type = 'file';
                input.accept = '.json';
                input.style.display = 'none';
                document.body.appendChild(input);

                input.addEventListener('change', (e) => this.handleImportLogs(e));
            }
            input.click();
        });

        // Filter listeners
        const filterEvents = ['change', 'input'];
        filterEvents.forEach(evt => {
            document.getElementById('logs-filter-status')?.addEventListener(evt, () => this.renderLogs());
            document.getElementById('logs-filter-date-start')?.addEventListener(evt, () => this.renderLogs());
            document.getElementById('logs-filter-date-end')?.addEventListener(evt, () => this.renderLogs());
            document.getElementById('logs-filter-search')?.addEventListener(evt, () => {
                // simple debounce for search
                clearTimeout(this._logSearchTimeout);
                this._logSearchTimeout = setTimeout(() => this.renderLogs(), 300);
            });
        });

        // Auto-Delete Setting Listener
        document.getElementById('config-log-auto-delete')?.addEventListener('change', (e) => {
            const val = parseInt(/** @type {HTMLInputElement} */(e.target).value, 10);
            if (!isNaN(val) && val >= 0) {
                Config.LOG_AUTO_DELETE_DAYS = val;
                saveConfig();
                if (val > 0) {
                    Logger.deleteOlderThan(val).then(count => {
                        if (count > 0) this.showToast(`Pruned ${count} old logs`, 'info');
                    });
                }
            }
        });
    },

    async handleExportLogs() {
        const btn = /** @type {HTMLButtonElement} */ (document.getElementById('export-logs-btn'));
        const originalText = btn.innerHTML;
        try {
            btn.innerHTML = '⏳ Exporting...';
            btn.disabled = true;

            const logs = await Logger.getAll();
            const blob = new Blob([JSON.stringify(logs, null, 2)], { type: 'application/json' });
            const url = URL.createObjectURL(blob);

            const a = document.createElement('a');
            a.href = url;
            a.download = `wildcards-api-logs-${new Date().toISOString().slice(0, 19).replace(/:/g, '-')}.json`;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(url);

            this.showToast(`Exported ${logs.length} logs`, 'success');
        } catch (error) {
            console.error("Export failed:", error);
            this.showNotification(`Export failed: ${error.message}`);
        } finally {
            btn.innerHTML = originalText;
            btn.disabled = false;
        }
    },

    async handleImportLogs(e) {
        const file = /** @type {HTMLInputElement} */ (e.target).files[0];
        if (!file) return;

        try {
            const text = await file.text();
            const logs = JSON.parse(text);

            if (!Array.isArray(logs)) throw new Error("Invalid log file format");

            const count = await Logger.import(logs);
            this.showToast(`Imported ${count} logs successfully`, 'success');
            this.renderLogs();
        } catch (error) {
            console.error("Import failed:", error);
            this.showNotification(`Import failed: ${error.message}`);
        }

        // Reset input
        e.target.value = '';
    },

    async renderLogs() {
        const container = document.getElementById('api-logs-container');
        if (!container) return;

        // Get filter values
        const statusFilter = /** @type {HTMLSelectElement} */ (document.getElementById('logs-filter-status'))?.value || 'all';
        const searchQuery = /** @type {HTMLInputElement} */ (document.getElementById('logs-filter-search'))?.value.toLowerCase() || '';
        const dateStartStr = /** @type {HTMLInputElement} */ (document.getElementById('logs-filter-date-start'))?.value;
        const dateEndStr = /** @type {HTMLInputElement} */ (document.getElementById('logs-filter-date-end'))?.value;

        try {
            let logs;
            if (dateStartStr || dateEndStr) {
                const start = dateStartStr ? new Date(dateStartStr).getTime() : 0;
                // End of day for end date
                const end = dateEndStr ? new Date(dateEndStr).setHours(23, 59, 59, 999) : Date.now() + 86400000;
                logs = await Logger.query({ start, end, limit: 1000 });
            } else {
                logs = await Logger.getRecent(200);
            }

            // Update Badge
            const badge = document.getElementById('logs-count-badge');
            if (badge) {
                const count = logs.length;
                badge.textContent = count > 999 ? '999+' : String(count);
                if (count > 0) badge.classList.remove('hidden');
                else badge.classList.add('hidden');
            }

            const filtered = logs.filter(log => {
                if (statusFilter !== 'all') {
                    if (statusFilter === 'error' && log.status !== 'error') return false;
                    if (statusFilter === 'success' && log.status !== 'success') return false;
                }
                if (searchQuery) {
                    const searchStr = (log.url + JSON.stringify(log.payload || '') + JSON.stringify(log.response || '') + (log.error || '')).toLowerCase();
                    if (!searchStr.includes(searchQuery)) return false;
                }
                return true;
            });

            if (filtered.length === 0) {
                container.innerHTML = '<p class="text-sm text-gray-500 text-center py-8">No matching logs found.</p>';
                return;
            }

            container.innerHTML = filtered.map(log => `
                <div class="log-entry bg-gray-900/50 rounded-lg border border-gray-700 overflow-hidden mb-4 last:mb-0">
                    <div class="flex items-center justify-between p-2 bg-gray-800/80 border-b border-gray-700">
                        <div class="flex items-center gap-2">
                            <span class="text-[10px] font-mono px-2 py-0.5 rounded ${log.status === 'success' ? 'bg-green-900/40 text-green-400' : log.status === 'error' ? 'bg-red-900/40 text-red-400' : 'bg-yellow-900/40 text-yellow-400'}">
                                ${log.status.toUpperCase()}
                            </span>
                            <span class="text-[10px] text-gray-500 font-mono">${log.timestamp}</span>
                            <span class="text-xs text-indigo-400 font-medium truncate max-w-[250px]" title="${sanitize(log.url)}">${sanitize(truncate(log.url, 50, 'start'))}</span>
                        </div>
                        <div class="flex items-center gap-2">
                             <button class="text-[10px] bg-gray-700 hover:bg-gray-600 px-2 py-0.5 rounded transition-colors"
                                onclick="UI.copyToClipboard('${this.generateCurl(log).replace(/'/g, "\\'")}')">
                                Copy cURL
                            </button>
                            <span class="text-[10px] text-gray-500">${log.duration}ms</span>
                        </div>
                    </div>
                    <div class="p-3 space-y-3">
                        <details class="group">
                            <summary class="text-xs text-gray-400 hover:text-gray-200 cursor-pointer select-none flex items-center gap-2">
                                <span class="transition-transform group-open:rotate-90">▶</span>
                                📤 Request Details
                            </summary>
                            <div class="mt-2 space-y-2 pl-4 border-l border-gray-700">
                                 <div class="text-[10px] text-gray-500 font-mono">
                                    <div class="font-bold text-indigo-300 mb-1">Headers:</div>
                                    <pre>${JSON.stringify(log.headers, null, 2)}</pre>
                                 </div>
                                 <div class="text-[10px] text-gray-400 font-mono">
                                    <div class="font-bold text-indigo-300 mb-1">Payload:</div>
                                    <pre class="bg-black/30 p-2 rounded max-h-40 overflow-auto custom-scrollbar whitespace-pre-wrap">${JSON.stringify(log.payload, null, 2)}</pre>
                                 </div>
                            </div>
                        </details>
                        <details class="group" open>
                            <summary class="text-xs text-gray-400 hover:text-gray-200 cursor-pointer select-none flex items-center justify-between gap-2">
                                <div class="flex items-center gap-2">
                                    <span class="transition-transform group-open:rotate-90">▶</span>
                                    📥 Raw Response
                                </div>
                                <button class="copy-log-resp-btn text-[10px] bg-indigo-900/40 hover:bg-indigo-800 text-indigo-300 px-2 py-0.5 rounded transition-colors flex items-center gap-1" 
                                        data-id="${log.id}" onclick="event.stopPropagation();">
                                    📋 Copy Response
                                </button>
                            </summary>
                            <div class="mt-2 pl-4 border-l border-gray-700">
                                <pre class="text-[10px] font-mono bg-black/40 p-2 rounded max-h-80 overflow-auto custom-scrollbar ${log.status === 'error' ? 'text-red-300' : 'text-green-300'} whitespace-pre-wrap">${sanitize(typeof log.response === 'string' ? log.response : JSON.stringify(log.response, null, 2))}</pre>
                            </div>
                        </details>
                        ${log.error ? `<div class="text-[10px] text-red-400 font-mono bg-red-900/20 p-2 rounded border border-red-800/50">⚠️ Error: ${sanitize(log.error)}</div>` : ''}
                    </div>
                </div>
            `).join('');

        } catch (e) {
            console.error("Failed to load selected logs:", e);
            container.innerHTML = '<p class="text-sm text-red-500 text-center py-8">Failed to load logs from storage.</p>';
        }
    },

    generateCurl(log) {
        let cmd = `curl -X POST '${log.url}'`;
        if (log.headers) {
            for (const [key, value] of Object.entries(log.headers)) {
                cmd += ` -H '${key}: ${value}'`;
            }
        }
        if (log.payload) {
            cmd += ` -d '${JSON.stringify(log.payload)}'`;
        }
        return cmd;
    },

    async copyToClipboard(text) {
        try {
            await navigator.clipboard.writeText(text);
            this.showToast('Copied to clipboard!', 'success');
        } catch (err) {
            console.error('Failed to copy:', err);
            this.showToast('Failed to copy', 'error');
        }
    },

    handleStateUpdate(e) {
        const { path, value, type } = e.detail;

        // path is Array e.g. ['wildcards', 'Characters'] or ['wildcards', 'Characters', 'wildcards', '0']

        if (path[0] === 'pinnedCategories') {
            this.renderAll();
            return;
        }

        if (path[0] !== 'wildcards') {
            // Handle global settings changes if needed
            return;
        }

        // Fix for UI Refresh issue on Import/Reset
        // If the path is exactly ['wildcards'] or just has length 1 but we can't determine specific op,
        // and especially if it's a 'set' operation on the root, we must re-render all.
        if (path.length === 1 && path[0] === 'wildcards') {
            this.renderAll();
            return;
        }

        const wildcardsPath = path.slice(1); // Remove 'wildcards' prefix

        // CASE 0: Root wildcards object replaced (Import/Reset)
        if (wildcardsPath.length === 0) {
            this.renderAll();
            return;
        }

        const relevantKey = wildcardsPath[0];
        const stringPath = wildcardsPath.join('/');

        // CASE 1: Top-level category added/removed
        if (wildcardsPath.length === 1) {
            const key = wildcardsPath[0];
            const fullPath = key; // Top level

            if (type === 'delete' || value === undefined) {
                const el = this.elements.container.querySelector(`details[data-path="${fullPath}"]`);
                if (el) el.remove();
            } else {
                // Addition or full replace
                // Check if exists
                const existing = this.elements.container.querySelector(`details[data-path="${fullPath}"]`);

                // Calculate index for tinting
                const allKeys = Object.keys(State.state.wildcards || {}).sort((a, b) => a.localeCompare(b));
                const index = allKeys.indexOf(key);

                if (existing) {
                    // Replace content? Or just update? For now, re-render category is safest for full object replacement
                    const newEl = this.createCategoryElement(key, value, 0, fullPath, index);
                    // Preserve state (open/closed)
                    if (existing.hasAttribute('open')) {
                        newEl.setAttribute('open', '');
                    }
                    existing.replaceWith(newEl);
                } else {
                    // Add new
                    const newEl = this.createCategoryElement(key, value, 0, fullPath, index);
                    // Need to insert in correct sort order... for now append
                    // To do it right: find first sibling that should come AFTER this one and insertBefore
                    let inserted = false;
                    const children = this.elements.container.children;
                    for (let i = 0; i < children.length; i++) {
                        const child = children[i];
                        if (child.classList.contains('category-item')) {
                            const childPath = child.dataset.path;
                            // Check if childPath > fullPath
                            if (childPath.localeCompare(fullPath) > 0) {
                                this.elements.container.insertBefore(newEl, child);
                                inserted = true;
                                break;
                            }
                        }
                    }

                    if (!inserted) {
                        this.elements.container.insertBefore(newEl, this.elements.container.querySelector('.placeholder-category'));
                    }
                }
            }
            this.updateStats();
            return;
        }

        // CASE 2: Nested update
        // Find the closest rendered parent (Category or Wildcard List)
        // Since we are doing targeted updates, we need to identify WHAT changed.

        const parentPath = wildcardsPath.slice(0, -1).join('/'); // Path up to the changed property
        const changedProp = wildcardsPath[wildcardsPath.length - 1]; // e.g. 'instruction', 'wildcards', or index '0'

        // If changed property is 'wildcards' array (full replace) or index inside it
        if (wildcardsPath.includes('wildcards')) {
            // It's inside a leaf node (wildcard list)
            // Find the card element
            // The path to the card is the path UP TO the key containing 'wildcards'
            // e.g. wildcards.Characters.wildcards -> path is 'Characters'
            // e.g. wildcards.Characters.Sub.wildcards -> path is 'Characters/Sub'

            let cardPathArr = [];
            for (let i = 0; i < wildcardsPath.length; i++) {
                if (wildcardsPath[i] === 'wildcards') break;
                cardPathArr.push(wildcardsPath[i]);
            }
            const cardPath = cardPathArr.join('/');

            const cardEl = this.findCardElement(cardPath);
            if (cardEl) {
                // Determine if we update single chip or full list
                // If path ends in index number, it's a specific item update
                // If path ends in 'wildcards' or 'length', it's a structure change

                // For simplicity in V1 refactor: Re-render the chips container only
                const data = State.getObjectByPath(cardPath);
                this.updateCardContent(cardEl, data, cardPath);
            }
            this.updateStats();
            return;
        }

        // Check if a subcategory was added/removed/renamed
        // If parentPath points to a valid category in DOM, re-render its content
        // But wait, if we renamed 'Mid' in 'Top/Mid', parentPath is 'Top'.
        // 'Top' should be re-rendered.
        const parentEl = this.findElement(parentPath);
        if (parentEl && parentEl.tagName === 'DETAILS') {
            const data = State.getObjectByPath(parentPath);
            if (data) {
                // Determine level
                const level = parseInt(parentEl.classList.value.match(/level-(\d+)/)?.[1] || '0');
                this.renderCategoryContent(parentEl, data, parentPath, level);
                this.updateStats();
                return;
            }
        }

        // CASE 3: Instruction update
        if (changedProp === 'instruction') {
            const targetPath = parentPath;
            const el = this.findElement(targetPath);
            if (el) {
                const input = el.querySelector('.custom-instructions-input');
                // @ts-ignore
                if (input && input.value !== value) input.value = value || '';
            }
        }

        this.updateStats();
    },

    renderAdvancedSettings() {
        // Mindmap Font Sizes
        /** @type {HTMLInputElement|null} */
        // @ts-ignore
        const nodeSizeInput = document.getElementById('config-mindmap-node-size');
        /** @type {HTMLInputElement|null} */
        // @ts-ignore
        const catSizeInput = document.getElementById('config-mindmap-category-size');

        if (nodeSizeInput) {
            nodeSizeInput.value = String(Config.MINDMAP_NODE_FONT_SIZE || 24);
        }
        if (catSizeInput) {
            catSizeInput.value = String(Config.MINDMAP_CATEGORY_FONT_SIZE || 32);
        }

        // Mindmap settings
        const mindmapCatSizeInput = document.getElementById('config-mindmap-category-size');
        const mindmapListSizeInput = document.getElementById('config-mindmap-list-size');
        const mindmapWildcardSizeInput = document.getElementById('config-mindmap-wildcard-size');

        if (mindmapCatSizeInput) /** @type {HTMLInputElement} */ (mindmapCatSizeInput).value = String(Config.MINDMAP_FONT_SIZE_CATEGORY || 96);
        if (mindmapListSizeInput) /** @type {HTMLInputElement} */ (mindmapListSizeInput).value = String(Config.MINDMAP_FONT_SIZE_LIST || 64);
        if (mindmapWildcardSizeInput) /** @type {HTMLInputElement} */ (mindmapWildcardSizeInput).value = String(Config.MINDMAP_FONT_SIZE_WILDCARD || 20);

        // Display & UI Settings
        /** @type {HTMLSelectElement|null} */
        // @ts-ignore
        const preferredViewSelect = document.getElementById('config-preferred-view');
        if (preferredViewSelect) {
            preferredViewSelect.value = Config.PREFERRED_VIEW || 'list';
        }

        /** @type {HTMLInputElement|null} */
        // @ts-ignore
        const defaultWildcardsVisible = document.getElementById('config-default-wildcards-visible');
        if (defaultWildcardsVisible) {
            defaultWildcardsVisible.checked = Config.DEFAULT_WILDCARDS_VISIBLE !== false;
        }

        /** @type {HTMLInputElement|null} */
        // @ts-ignore
        const enableAnimations = document.getElementById('config-enable-animations');
        if (enableAnimations) {
            enableAnimations.checked = Config.ENABLE_ANIMATIONS !== false;
        }

        /** @type {HTMLInputElement|null} */
        // @ts-ignore
        const compactMode = document.getElementById('config-compact-mode');
        if (compactMode) {
            compactMode.checked = Config.COMPACT_CARD_MODE === true;
        }

        // Advanced Tab Settings
        /** @type {HTMLInputElement|null} */
        // @ts-ignore
        const historyLimitInput = document.getElementById('config-history-limit');
        if (historyLimitInput) {
            historyLimitInput.value = String(Config.HISTORY_LIMIT || 20);
        }

        /** @type {HTMLInputElement|null} */
        // @ts-ignore
        const searchDebounceInput = document.getElementById('config-search-debounce');
        if (searchDebounceInput) {
            searchDebounceInput.value = String(Config.SEARCH_DEBOUNCE_DELAY || 300);
        }

        /** @type {HTMLInputElement|null} */
        // @ts-ignore
        const autoSaveInput = document.getElementById('config-auto-save');
        if (autoSaveInput) {
            autoSaveInput.value = String(Config.AUTO_SAVE_INTERVAL || 0);
        }

        // Update theme toggle UI
        this.updateThemeToggleUI();

        // Apply styles
        this.updateMindmapStyles();

        // Apply body classes for initial state
        document.body.classList.toggle('reduce-motion', Config.ENABLE_ANIMATIONS === false);
        document.body.classList.toggle('compact-cards', Config.COMPACT_CARD_MODE === true);

        // Setup auto-save if configured
        if (Config.AUTO_SAVE_INTERVAL > 0) {
            this.setupAutoSave(Config.AUTO_SAVE_INTERVAL);
        }

        // Hybrid Template Engine settings
        /** @type {HTMLInputElement|null} */
        // @ts-ignore
        const useHybridEngine = document.getElementById('config-use-hybrid-engine');
        if (useHybridEngine) {
            useHybridEngine.checked = Config.USE_HYBRID_ENGINE === true;
        }

        /** @type {HTMLSelectElement|null} */
        // @ts-ignore
        const templateMode = document.getElementById('config-template-mode');
        if (templateMode) {
            templateMode.value = Config.TEMPLATE_MODE || 'wildcard';
        }

        // Guidance Step Setting
        /** @type {HTMLInputElement|null} */
        const showGuidanceStep = /** @type {HTMLInputElement|null} */ (document.getElementById('config-show-guidance-step'));
        if (showGuidanceStep) {
            showGuidanceStep.checked = Config.SHOW_GUIDANCE_STEP !== false;
        }
    },

    updateMindmapStyles() {
        const root = document.documentElement;
        const animateToggle = document.getElementById('config-enable-animations');
        if (animateToggle) /** @type {HTMLInputElement} */ (animateToggle).checked = Config.ENABLE_ANIMATIONS;

        // Apply Mindmap Font Sizes
        root.style.setProperty('--mindmap-font-size-category', `${Config.MINDMAP_FONT_SIZE_CATEGORY || 96}px`);
        root.style.setProperty('--mindmap-font-size-list', `${Config.MINDMAP_FONT_SIZE_LIST || 64}px`);
        root.style.setProperty('--mindmap-font-size-wildcard', `${Config.MINDMAP_FONT_SIZE_WILDCARD || 20}px`);
    },

    /**
     * Update the theme toggle button UI to reflect current theme
     */
    updateThemeToggleUI() {
        const themeToggle = document.getElementById('config-theme-toggle');
        if (themeToggle) {
            const isLight = document.documentElement.classList.contains('light');
            const icon = themeToggle.querySelector('.theme-icon');
            const label = themeToggle.querySelector('.theme-label');
            if (icon) icon.textContent = isLight ? '☀️' : '🌙';
            if (label) label.textContent = isLight ? 'Light Mode' : 'Dark Mode';
        }
    },

    /**
     * Filter settings based on search query
     * @param {string} query - The search query
     */
    filterSettings(query) {
        const settingsGroups = document.querySelectorAll('.setting-group');
        const tabContents = document.querySelectorAll('.settings-tab-content');
        const tabs = document.querySelectorAll('.settings-tab');

        if (!query) {
            // Show all, restore normal tab behavior
            settingsGroups.forEach(g => g.classList.remove('hidden', 'settings-search-highlight'));
            tabContents.forEach(tc => {
                if (!tc.classList.contains('active-search')) {
                    tc.classList.add('hidden');
                }
            });
            // Show only active tab
            const activeTab = document.querySelector('.settings-tab.active');
            if (activeTab) {
                const activeTabId = /** @type {HTMLElement} */ (activeTab).dataset.tab;
                tabContents.forEach(tc => {
                    tc.classList.toggle('hidden', tc.id !== `settings-tab-${activeTabId}`);
                });
            }
            return;
        }

        // Filter mode: show all matching settings across all tabs
        let matchCount = 0;
        const tabMatches = new Map();

        settingsGroups.forEach(group => {
            const text = group.textContent?.toLowerCase() || '';
            const matches = text.includes(query);
            group.classList.toggle('hidden', !matches);
            group.classList.toggle('settings-search-highlight', matches && query.length > 1);

            if (matches) {
                matchCount++;
                // Track which tab this setting belongs to
                const tabContent = group.closest('.settings-tab-content');
                if (tabContent) {
                    const tabId = tabContent.id.replace('settings-tab-', '');
                    tabMatches.set(tabId, (tabMatches.get(tabId) || 0) + 1);
                }
            }
        });

        // Show all tabs that have matches
        tabContents.forEach(tc => {
            const tabId = tc.id.replace('settings-tab-', '');
            tc.classList.toggle('hidden', !tabMatches.has(tabId));
        });

        // Highlight tabs with matches
        tabs.forEach(tab => {
            const tabId = /** @type {HTMLElement} */ (tab).dataset.tab;
            const hasMatches = tabMatches.has(tabId);
            tab.classList.toggle('has-matches', hasMatches);
        });
    },

    /**
     * Auto-save timer reference
     * @type {number|null}
     */
    _autoSaveTimer: null,

    /**
     * Setup or clear the auto-save interval
     * @param {number} intervalMs - Interval in milliseconds, 0 to disable
     */
    setupAutoSave(intervalMs) {
        if (this._autoSaveTimer) {
            clearInterval(this._autoSaveTimer);
            this._autoSaveTimer = null;
        }

        if (intervalMs > 0) {
            // @ts-ignore
            this._autoSaveTimer = setInterval(() => {
                // Trigger state save without notification
                if (typeof State !== 'undefined' && State.state) {
                    State.save(true); // silently save
                }
            }, intervalMs);
        }
    },

    /**
     * Get list of storage profiles from localStorage
     * @returns {string[]} Array of profile names
     */
    getStorageProfiles() {
        const saved = localStorage.getItem('wildcards_storage_profiles');
        if (saved) {
            try {
                return JSON.parse(saved);
            } catch (e) {
                return ['default'];
            }
        }
        return ['default'];
    },

    /**
     * Save storage profiles list to localStorage
     * @param {string[]} profiles - Array of profile names
     */
    saveStorageProfiles(profiles) {
        localStorage.setItem('wildcards_storage_profiles', JSON.stringify(profiles));
    },

    /**
     * Initialize Storage Profiles UI and logic
     */
    initStorageProfiles() {
        const profileSelect = /** @type {HTMLSelectElement|null} */ (document.getElementById('storage-profile-select'));
        const newProfileBtn = document.getElementById('new-profile-btn');
        const deleteProfileBtn = document.getElementById('delete-profile-btn');
        const currentStorageKeyEl = document.getElementById('current-storage-key');

        if (!profileSelect) return;

        // Populate profile dropdown
        const profiles = this.getStorageProfiles();
        profileSelect.innerHTML = '';
        profiles.forEach(profile => {
            const option = document.createElement('option');
            option.value = profile;
            option.textContent = profile === 'default' ? 'Default' : profile;
            profileSelect.appendChild(option);
        });

        // Set current profile
        profileSelect.value = Config.STORAGE_PROFILE || 'default';
        this.updateStorageKeyDisplay(currentStorageKeyEl);

        // Profile change handler
        profileSelect.addEventListener('change', () => {
            const newProfile = profileSelect.value;
            if (newProfile !== Config.STORAGE_PROFILE) {
                this.switchStorageProfile(newProfile);
            }
        });

        // New profile handler
        newProfileBtn?.addEventListener('click', () => {
            this.showNotification('Enter a name for the new profile:', true, null, true, [
                {
                    text: 'Create',
                    class: 'bg-indigo-600 hover:bg-indigo-700 text-white font-bold py-2 px-4 rounded',
                    onClick: () => {
                        const input = document.querySelector('#notification-dialog input');
                        const name = /** @type {HTMLInputElement} */ (input)?.value?.trim();
                        if (name && name.length > 0) {
                            this.createStorageProfile(name);
                        }
                        this.elements.dialog.close();
                    }
                },
                {
                    text: 'Cancel',
                    class: 'bg-gray-600 hover:bg-gray-700 text-white font-bold py-2 px-4 rounded',
                    onClick: () => {
                        this.elements.dialog.close();
                    }
                }
            ]);
        });

        // Delete profile handler
        deleteProfileBtn?.addEventListener('click', () => {
            const currentProfile = Config.STORAGE_PROFILE || 'default';
            if (currentProfile === 'default') {
                this.showToast('Cannot delete the default profile.', 'warning');
                return;
            }

            this.showNotification(`Are you sure you want to delete profile "${currentProfile}"? This will remove all data stored in this profile.`, true, null, false, [
                {
                    text: 'Delete',
                    class: 'bg-red-600 hover:bg-red-700 text-white font-bold py-2 px-4 rounded',
                    onClick: () => {
                        this.deleteStorageProfile(currentProfile);
                        this.elements.dialog.close();
                    }
                },
                {
                    text: 'Cancel',
                    class: 'bg-gray-600 hover:bg-gray-700 text-white font-bold py-2 px-4 rounded',
                    onClick: () => {
                        this.elements.dialog.close();
                    }
                }
            ]);
        });

        // Template Mode dropdown
        document.getElementById('config-template-mode')?.addEventListener('change', (e) => {
            Config.TEMPLATE_MODE = /** @type {HTMLSelectElement} */ (e.target).value;
            saveConfig();
        });
    },

    /**
     * Update the storage key display
     * @param {HTMLElement|null} element
     */
    updateStorageKeyDisplay(element) {
        if (element) {
            const profile = Config.STORAGE_PROFILE || 'default';
            const baseKey = Config.STORAGE_KEY || 'wildcardGeneratorState_v12';
            const key = profile === 'default' ? baseKey : `${baseKey}_${profile}`;
            element.textContent = key;
        }
    },

    /**
     * Switch to a different storage profile
     * @param {string} profileName
     */
    switchStorageProfile(profileName) {
        // Save current profile data first
        if (typeof State !== 'undefined') {
            State.save();
        }

        // Update config and reload
        Config.STORAGE_PROFILE = profileName;
        saveConfig();

        // Reload the page to load new profile data
        this.showToast(`Switching to profile "${profileName}"...`, 'info');
        setTimeout(() => {
            window.location.reload();
        }, 500);
    },

    /**
     * Create a new storage profile
     * @param {string} name - Profile name
     */
    createStorageProfile(name) {
        const profiles = this.getStorageProfiles();
        const sanitizedName = name.toLowerCase().replace(/[^a-z0-9_-]/g, '_');

        if (profiles.includes(sanitizedName)) {
            this.showToast(`Profile "${sanitizedName}" already exists.`, 'warning');
            return;
        }

        profiles.push(sanitizedName);
        this.saveStorageProfiles(profiles);

        // Update dropdown
        const profileSelect = /** @type {HTMLSelectElement|null} */ (document.getElementById('storage-profile-select'));
        if (profileSelect) {
            const option = document.createElement('option');
            option.value = sanitizedName;
            option.textContent = sanitizedName;
            profileSelect.appendChild(option);
        }

        // Switch to new profile
        this.switchStorageProfile(sanitizedName);
    },

    /**
     * Delete a storage profile
     * @param {string} name - Profile name
     */
    deleteStorageProfile(name) {
        if (name === 'default') return;

        const profiles = this.getStorageProfiles().filter(p => p !== name);
        this.saveStorageProfiles(profiles);

        // Clear profile data from localStorage
        const baseKey = Config.STORAGE_KEY || 'wildcardGeneratorState_v12';
        const profileKey = `${baseKey}_${name}`;
        localStorage.removeItem(profileKey);
        localStorage.removeItem(`${profileKey}_history`);

        // Switch back to default
        this.switchStorageProfile('default');
    },


    /**
     * Handle batch of state changes from undo/redo operations.
     * Applies granular updates instead of full re-render.
     * @param {Array<{path: string[], type: string, value: any}>} changes
     */
    handleStatePatch(changes) {
        // Track paths that need stats update
        let needsStatsUpdate = false;

        for (const change of changes) {
            const { path, type, value } = change;

            // Skip non-wildcard changes or handle them specially
            if (path[0] === 'systemPrompt') {
                const globalPrompt = document.getElementById('global-prompt');
                // @ts-ignore
                if (globalPrompt) globalPrompt.value = value || '';
                continue;
            }

            if (path[0] === 'suggestItemPrompt') {
                const suggestionPrompt = document.getElementById('suggestion-prompt');
                // @ts-ignore
                if (suggestionPrompt) suggestionPrompt.value = value || '';
                continue;
            }

            if (path[0] === 'templatePrompt') {
                const templatePrompt = document.getElementById('template-prompt');
                // @ts-ignore
                if (templatePrompt) templatePrompt.value = value || '';
                continue;
            }

            if (path[0] === 'pinnedCategories') {
                // Full re-render needed for pinned changes
                this.renderAll();
                return;
            }

            // Delegate to handleStateUpdate for wildcards changes
            if (path[0] === 'wildcards') {
                needsStatsUpdate = true;
                // Create a synthetic event detail to reuse handleStateUpdate logic
                this.handleStateUpdate({
                    detail: { path, value, type }
                });
            }
        }

        if (needsStatsUpdate) {
            this.updateStats();
        }
    },

    findElement(path) {
        return document.querySelector(`[data-path="${path}"]`);
    },

    renderApiSettings() {
        const container = document.getElementById('api-settings-container');
        const template = document.getElementById('api-settings-template');
        if (!container || !template) return;

        const providers = [
            {
                id: 'openrouter',
                title: 'OpenRouter API',
                iconUrl: 'https://openrouter.ai/favicon.ico',
                linkUrl: 'https://openrouter.ai/keys',
                apiKeyId: 'openrouter-api-key',
                apiKeyPlaceholder: 'sk-or-...',
                modelNameId: 'openrouter-model-name',
                modelListId: 'openrouter-model-list',
                modelPlaceholder: 'e.g., openai/gpt-4o',
                loadingId: 'openrouter-model-loading-indicator',
                errorId: 'openrouter-model-error-indicator',
                showKeyHelp: true,
                showTip: true,
                tipText: 'OpenRouter provides access to hundreds of models (Chat-GPT, Claude, Gemini, Deepseek, GLM, etc) many of them for free.',
                extraOptions: true
            },
            {
                id: 'gemini',
                title: 'Gemini API',
                linkUrl: 'https://aistudio.google.com/app/apikey',
                apiKeyId: 'gemini-api-key',
                apiKeyPlaceholder: 'AIzaSy...',
                modelNameId: 'gemini-model-name',
                modelListId: 'gemini-model-list',
                modelPlaceholder: 'e.g., gemini-1.5-flash',
                loadingId: 'gemini-model-loading-indicator',
                errorId: 'gemini-model-error-indicator',
                showKeyHelp: false
            },
            {
                id: 'groq',
                title: 'Groq API',
                linkUrl: 'https://console.groq.com/keys',
                apiKeyId: 'groq-api-key',
                apiKeyPlaceholder: 'gsk_...',
                modelNameId: 'groq-model-name',
                modelListId: 'groq-model-list',
                modelPlaceholder: 'e.g., llama3-70b-8192',
                loadingId: 'groq-model-loading-indicator',
                errorId: 'groq-model-error-indicator',
                showKeyHelp: false
            },
            {
                id: 'custom',
                title: 'Custom API',
                isCustom: true,
                apiKeyId: 'custom-api-key',
                apiKeyPlaceholder: 'Enter API key if required',
                apiKeyOptional: true,
                modelNameId: 'custom-model-name',
                modelListId: 'custom-model-list',
                modelPlaceholder: 'Enter model identifier',
                apiUrlId: 'custom-api-url',
                loadingId: 'custom-model-loading-indicator',
                errorId: 'custom-model-error-indicator'
            }
        ];

        container.innerHTML = '';

        providers.forEach(p => {
            // @ts-ignore
            const clone = template.content.cloneNode(true);
            const panel = clone.querySelector('.api-settings-panel');
            panel.id = `settings-${p.id}`;

            // Header
            const titleEl = clone.querySelector('.provider-title');
            if (p.iconUrl) {
                const img = document.createElement('img');
                img.src = p.iconUrl;
                img.className = 'w-5 h-5 opacity-80';
                titleEl.appendChild(img);
                titleEl.appendChild(document.createTextNode(' ' + p.title));
            } else {
                titleEl.textContent = p.title;
            }

            const headerLink = clone.querySelector('.header-section a');
            if (p.linkUrl) {
                headerLink.href = p.linkUrl;
            } else {
                headerLink.remove();
            }

            if (p.isCustom) {
                clone.querySelector('.custom-badge').classList.remove('hidden');
                const urlSection = clone.querySelector('.custom-url-section');
                urlSection.classList.remove('hidden');
                urlSection.querySelector('input').id = p.apiUrlId;
                // Populate Custom URL
                if (Config[p.apiUrlId] || Config.API_URL_CUSTOM) {
                    urlSection.querySelector('input').value = Config[p.apiUrlId] || Config.API_URL_CUSTOM;
                }
                // Bind Save Logic
                urlSection.querySelector('input').addEventListener('change', (e) => {
                    Config.API_URL_CUSTOM = /** @type {HTMLInputElement} */ (e.target).value;
                    saveConfig();
                });
            }

            // API Key
            const apiKeyInput = clone.querySelector('.api-key-input');
            apiKeyInput.id = p.apiKeyId;
            apiKeyInput.placeholder = p.apiKeyPlaceholder;

            // POPULATE KEY FROM CONFIG
            const configKey = `${p.id.toUpperCase()}_API_KEY`;
            if (Config[configKey]) {
                apiKeyInput.value = Config[configKey];
            }

            // Associate label with API key input
            const apiKeyLabel = apiKeyInput.closest('div').previousElementSibling;
            if (apiKeyLabel && apiKeyLabel.tagName === 'LABEL') {
                apiKeyLabel.htmlFor = p.apiKeyId;
            }

            // Toggle visibility button ARIA
            const toggleBtn = clone.querySelector('.toggle-visibility-btn');
            if (toggleBtn) {
                toggleBtn.setAttribute('aria-label', 'Show API Key');
                toggleBtn.setAttribute('aria-pressed', 'false');

                // Toggle Visibility Logic
                toggleBtn.addEventListener('click', () => {
                    const isVisible = apiKeyInput.type === 'text';
                    apiKeyInput.type = isVisible ? 'password' : 'text';
                    toggleBtn.setAttribute('aria-label', isVisible ? 'Show API Key' : 'Hide API Key');
                    toggleBtn.setAttribute('aria-pressed', (!isVisible).toString());
                    toggleBtn.querySelector('.eye-icon .eye-slash').classList.toggle('hidden', isVisible);
                    toggleBtn.querySelector('.eye-icon path:not(.eye-slash)').classList.toggle('hidden', !isVisible);
                });
            }

            // Copy API Key Button (UX Improvement)
            const copyKeyBtn = document.createElement('button');
            copyKeyBtn.className = 'input-icon-btn right-8 mr-1 text-gray-500 hover:text-white transition-colors';
            copyKeyBtn.title = 'Copy API Key';
            copyKeyBtn.setAttribute('aria-label', 'Copy API Key to clipboard');
            copyKeyBtn.innerHTML = `
                <svg class="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M8 5H6a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2v-1M8 5a2 2 0 002 2h2a2 2 0 002-2M8 5a2 2 0 012-2h2a2 2 0 012 2m0 0h2a2 2 0 012 2v3m2 4H10m0 0l3-3m-3 3l3 3" />
                </svg>
            `;

            // Adjust input padding to accommodate both buttons
            apiKeyInput.classList.remove('pr-10');
            apiKeyInput.classList.add('pr-20');

            // Insert copy button before toggle button
            if (toggleBtn) {
                toggleBtn.parentNode.insertBefore(copyKeyBtn, toggleBtn);
            }

            copyKeyBtn.addEventListener('click', async () => {
                if (apiKeyInput.value) {
                    try {
                        await navigator.clipboard.writeText(apiKeyInput.value);
                        UI.showToast('API Key copied to clipboard', 'success');
                    } catch (err) {
                        UI.showToast('Failed to copy', 'error');
                    }
                } else {
                    UI.showToast('No API Key to copy', 'info');
                }
            });

            if (p.apiKeyOptional) {
                clone.querySelector('.optional-text').classList.remove('hidden');
            }

            if (p.showKeyHelp) {
                clone.querySelector('.key-help-text').classList.remove('hidden');
            }

            // Check Persistence state
            const rememberCheckbox = clone.querySelector('.api-key-remember');
            if (localStorage.getItem(`wildcards_api_key_${p.id}`)) {
                rememberCheckbox.checked = true;
            }

            // Bind API Key Saving
            const handleSaveKey = (showToast = false) => {
                const key = apiKeyInput.value.trim();
                const persist = rememberCheckbox.checked;
                saveApiKey(p.id, key, persist).then(validation => {
                    if (!validation.isValid) {
                        apiKeyInput.classList.add('input-error');
                        if (showToast) this.showToast(validation.error, 'warning');
                    } else {
                        apiKeyInput.classList.remove('input-error');
                    }
                });
            };

            apiKeyInput.addEventListener('input', () => {
                apiKeyInput.classList.remove('input-error');
                handleSaveKey(false);
            });
            apiKeyInput.addEventListener('change', () => handleSaveKey(true));
            rememberCheckbox.addEventListener('change', handleSaveKey);

            // Model Name Input Wrapper
            const modelInputWrapper = document.createElement('div');
            modelInputWrapper.className = 'relative w-full';

            const modelInput = clone.querySelector('.model-name-input');
            modelInput.id = p.modelNameId;
            modelInput.setAttribute('list', p.modelListId);
            modelInput.placeholder = p.modelPlaceholder;
            modelInput.classList.add('pr-8'); // Space for X button

            // Clear Button
            const clearBtn = document.createElement('button');
            clearBtn.type = 'button';
            clearBtn.className = 'model-clear-btn absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 hover:text-white hidden';
            clearBtn.innerHTML = '✕';
            clearBtn.ariaLabel = 'Clear model name';

            // Logic for clear button
            const updateClearBtn = () => {
                if (modelInput.value) clearBtn.classList.remove('hidden');
                else clearBtn.classList.add('hidden');
            };

            modelInput.addEventListener('input', updateClearBtn);

            // AUTO-SAVE MODEL NAME
            const configModelKey = `MODEL_NAME_${p.id.toUpperCase()}`;
            if (Config[configModelKey]) {
                modelInput.value = Config[configModelKey];
            }

            const saveModelName = () => {
                Config[configModelKey] = modelInput.value;
                saveConfig();
            };

            modelInput.addEventListener('input', saveModelName);
            modelInput.addEventListener('change', saveModelName);

            // Initial check
            setTimeout(updateClearBtn, 100);

            clearBtn.addEventListener('click', () => {
                modelInput.value = '';
                updateClearBtn();
                modelInput.focus();
                modelInput.dispatchEvent(new Event('change', { bubbles: true })); // Notify app
            });

            // Move input into wrapper and insert wrapper
            modelInput.parentNode.insertBefore(modelInputWrapper, modelInput);
            modelInputWrapper.appendChild(modelInput);
            modelInputWrapper.appendChild(clearBtn);

            // Associate label with Model Name input
            // (Parent node changed)
            const wrapperContainer = modelInputWrapper.parentNode;
            const modelLabel = wrapperContainer.previousSibling;
            // @ts-ignore
            if (modelLabel && modelLabel.tagName === 'LABEL') {
                // @ts-ignore
                modelLabel.htmlFor = p.modelNameId;
            }

            // Extra Options (Filters & Refresh)
            if (p.extraOptions) {
                // Refresh Button
                const refreshBtn = document.createElement('button');
                refreshBtn.className = 'refresh-models-btn p-2 rounded-md bg-gray-700 hover:bg-gray-600 text-gray-300 transition-colors ml-1';
                refreshBtn.innerHTML = '<span aria-hidden="true">🔄</span>';
                refreshBtn.setAttribute('aria-label', 'Refresh Model List');
                refreshBtn.title = 'Refresh Model List';
                refreshBtn.dataset.provider = p.id;

                // Append refresh button AFTER the wrapper (sibling to wrapper)
                // Use a flex container for wrapper + refresh btn?
                // The current layout seems to expect input to be direct child of a flex/grid cell?
                // Let's ensure structure.

                const containerDiv = document.createElement('div');
                containerDiv.className = 'flex items-center w-full';
                modelInputWrapper.parentNode.replaceChild(containerDiv, modelInputWrapper);
                containerDiv.appendChild(modelInputWrapper);
                containerDiv.appendChild(refreshBtn);

                // Checkboxes Container
                const filtersDiv = document.createElement('div');
                filtersDiv.className = 'flex flex-wrap gap-4 mt-2 text-sm text-gray-300';

                // ... checkboxes ...
                // Free Only
                const freeLabel = document.createElement('label');
                freeLabel.className = 'flex items-center gap-2 cursor-pointer';
                freeLabel.innerHTML = `<input type="checkbox" id="${p.id}-free-only" class="w-4 h-4 text-indigo-600 bg-gray-700 border-gray-500 rounded focus:ring-indigo-500"> <span>Free Models Only</span>`;

                // JSON Support
                const jsonLabel = document.createElement('label');
                jsonLabel.className = 'flex items-center gap-2 cursor-pointer';
                jsonLabel.innerHTML = `<input type="checkbox" id="${p.id}-json-only" class="w-4 h-4 text-indigo-600 bg-gray-700 border-gray-500 rounded focus:ring-indigo-500"> <span>Require JSON Support</span>`;

                filtersDiv.appendChild(freeLabel);
                filtersDiv.appendChild(jsonLabel);

                // Insert filters after the container
                containerDiv.parentNode.insertBefore(filtersDiv, containerDiv.nextSibling);

                // Re-bind refresh click manually or delegate? 
                // Currently handled? ui.js doesn't seem to bind refresh click in bindGlobalEvents for these dynamic ones?
                // Ah, bindGlobalEvents might need to delegate.
                // Or I bind it here.
                refreshBtn.addEventListener('click', (e) => {
                    // Trigger refresh logic
                    // For now, let's trigger the testConnection logic again to refresh list
                    /** @type {HTMLButtonElement} */
                    const btn = /** @type {HTMLButtonElement} */ (e.currentTarget);
                    btn.classList.add('animate-spin');
                    // Note: Api is imported in app.js and exposed globally
                    // @ts-ignore
                    window.Api?.testConnection(p.id, null, Config[`${p.id.toUpperCase()}_API_KEY`]).then(models => {
                        this.populateModelList(p.id, models);
                        btn.classList.remove('animate-spin');
                        this.showToast(`Fetched ${models?.length || 0} models`, 'success');
                    }).catch((err) => {
                        btn.classList.remove('animate-spin');
                        this.showToast(`Failed to fetch models: ${err.message}`, 'error');
                        console.error('Refresh models error:', err);
                    });
                });
            }

            const datalist = clone.querySelector('.model-list');
            datalist.id = p.modelListId;

            const testBtn = clone.querySelector('.test-conn-btn');
            testBtn.dataset.provider = p.id;

            const testModelBtn = clone.querySelector('.test-model-btn');
            if (testModelBtn) testModelBtn.dataset.provider = p.id;

            const benchmarkBtn = clone.querySelector('.benchmark-btn');
            if (benchmarkBtn) benchmarkBtn.dataset.provider = p.id;

            const loadingInd = clone.querySelector('.loading-indicator');
            loadingInd.id = p.loadingId || `loading-${p.id}`;
            loadingInd.setAttribute('aria-live', 'polite');

            const errorInd = clone.querySelector('.error-indicator');
            errorInd.id = p.errorId || `error-${p.id}`;
            errorInd.setAttribute('aria-live', 'assertive');

            // Tip
            if (p.showTip) {
                const tipBox = clone.querySelector('.tip-box');
                tipBox.classList.remove('hidden');
                tipBox.querySelector('.tip-text').textContent = p.tipText;
            }

            // Advanced Model Settings Binding
            const settingsInputs = clone.querySelectorAll('[data-setting]');
            settingsInputs.forEach(input => {
                const settingKey = input.dataset.setting;
                const displayEl = clone.querySelector(`[data-for="setting-${settingKey.replace('MODEL_', '').toLowerCase().replace(/_/g, '-')}"]`);

                // Set initial value
                if (Config[settingKey] !== undefined) {
                    input.value = Config[settingKey];
                    // Update display if exists
                    if (displayEl) displayEl.textContent = Config[settingKey];
                }

                // Bind Event
                input.addEventListener('input', (e) => {
                    const val = (input.type === 'number' || input.type === 'range') ? parseFloat(e.target.value) : e.target.value;
                    Config[settingKey] = val;
                    saveConfig();

                    if (displayEl) displayEl.textContent = val;
                });
            });

            container.appendChild(clone);
        });

        // Restore active selection from Config
        const active = Config.API_ENDPOINT || 'openrouter';
        this.updateSettingsVisibility(active);
    },

    updateSettingsVisibility(provider) {
        document.querySelectorAll('.api-settings-panel').forEach(el => el.classList.add('hidden'));
        const selectedPanel = document.getElementById(`settings-${provider}`);
        if (selectedPanel) {
            selectedPanel.classList.remove('hidden');
        }
    },

    handleSearch(query) {
        const normalizedQuery = query.toLowerCase().trim();
        let matchCount = 0;

        // Clear previous highlights before scanning
        this.clearSearchHighlights();

        const scan = (el) => {
            let hasMatch = false;

            // Check if this element matches
            // It could be a category (details) or a wildcard card (div)
            const path = el.dataset.path;
            const nameEl = el.querySelector('.category-name, .wildcard-name');
            const name = nameEl ? nameEl.textContent.toLowerCase() : '';

            // Check wildcards inside if it's a card
            let wildcardsMatch = false;
            if (el.classList.contains('wildcard-card')) {
                const chips = el.querySelectorAll('.chip .editable-name');
                chips.forEach(chip => {
                    if (chip.textContent.toLowerCase().includes(normalizedQuery)) wildcardsMatch = true;
                });
            }

            // Check if logic matches
            if (normalizedQuery === '' || name.includes(normalizedQuery) || wildcardsMatch) {
                hasMatch = true;
                matchCount++;
            }

            // Recursive check for children categories
            // If I am a category, check my children. If any child matches, I must match (be visible)
            // But if I match myself, my children might not, but I am visible.

            // Actually, usually:
            // If query is empty -> Show all.
            // If query:
            //   Show item if:
            //     1. Name matches
            //     2. Contains matching wildcards
            //     3. Contains matching children

            if (el.tagName === 'DETAILS') {
                // Updated selectors to account for .accordion-wrapper
                const children = el.querySelectorAll(':scope > .accordion-wrapper > .content-wrapper > .category-item, :scope > .accordion-wrapper > .content-wrapper > .grid > .wildcard-card');
                let childMatched = false;
                children.forEach(child => {
                    if (scan(child)) childMatched = true;
                });

                if (childMatched) {
                    hasMatch = true;
                    el.open = true; // Auto expand to show result
                }
            }

            if (hasMatch || normalizedQuery === '') {
                el.classList.remove('hidden');
            } else {
                el.classList.add('hidden');
            }

            return hasMatch;
        };

        const topLevel = this.elements.container.querySelectorAll(':scope > .category-item');
        topLevel.forEach(el => scan(el));

        // Apply highlights after filtering if there's a query
        if (normalizedQuery) {
            this.applySearchHighlights(normalizedQuery);

            // Also highlight in Mindmap view if available
            // @ts-ignore
            if (window.Mindmap?.highlightSearch) {
                // @ts-ignore
                window.Mindmap.highlightSearch(normalizedQuery);
            }
        } else {
            // Clear mindmap highlights when search is cleared
            // @ts-ignore
            if (window.Mindmap?.highlightSearch) {
                // @ts-ignore
                window.Mindmap.highlightSearch('');
            }
        }

        // Enhancement #6: Empty Search State
        let emptyState = document.getElementById('search-empty-state');
        if (matchCount === 0 && normalizedQuery !== '') {
            if (!emptyState) {
                emptyState = document.createElement('div');
                emptyState.id = 'search-empty-state';
                emptyState.className = 'text-center p-8 text-gray-500 animate-fade-in';
                emptyState.setAttribute('aria-live', 'polite');
                emptyState.setAttribute('aria-atomic', 'true');
                emptyState.innerHTML = `
                    <div class="text-4xl mb-2 opacity-50">🔍</div>
                    <p class="text-lg">No wildcards found for "<span class="font-bold text-gray-400 search-term"></span>"</p>
                    <button class="clear-search-link text-indigo-400 hover:text-indigo-300 underline mt-2 text-sm">Clear search</button>
                `;
                this.elements.container.appendChild(emptyState);

                // Add click handler
                const link = /** @type {HTMLElement | null} */ (emptyState.querySelector('.clear-search-link'));
                if (link) link.onclick = () => {
                    const searchInput = /** @type {HTMLInputElement | null} */ (document.getElementById('search-wildcards'));
                    if (searchInput) {
                        searchInput.value = '';
                        searchInput.dispatchEvent(new Event('input'));
                        searchInput.focus();
                    }
                };
            }
            const termSpan = emptyState.querySelector('.search-term');
            if (termSpan) termSpan.textContent = query;
            emptyState.classList.remove('hidden');
        } else {
            if (emptyState) emptyState.classList.add('hidden');
        }

        if (this.elements.searchResultsCount) {
            this.elements.searchResultsCount.textContent = normalizedQuery ? `${matchCount} matches` : '';
        }
    },

    /**
     * Remove all search highlights from the UI
     */
    clearSearchHighlights() {
        document.querySelectorAll('mark.search-highlight').forEach(mark => {
            const parent = mark.parentNode;
            if (parent) {
                parent.replaceChild(document.createTextNode(mark.textContent || ''), mark);
                parent.normalize(); // Merge adjacent text nodes
            }
        });
    },

    /**
     * Apply search highlights to matching text in visible elements
     * @param {string} query - The normalized search query
     */
    applySearchHighlights(query) {
        if (!query) return;

        const regex = new RegExp(`(${query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi');

        // Combined DOM query to reduce layout thrashing and object creation
        const selectors = [
            '.category-item:not(.hidden) .category-name',
            '.wildcard-card:not(.hidden) .wildcard-name',
            '.wildcard-card:not(.hidden) .chip .editable-name'
        ].join(', ');

        document.querySelectorAll(selectors).forEach(el => {
            this.highlightTextInElement(el, regex);
        });
    },

    /**
     * Wrap matching text in an element with a highlight mark
     * @param {Element} el - The element to highlight text in
     * @param {RegExp} regex - The regex to match
     */
    highlightTextInElement(el, regex) {
        const text = el.textContent || '';
        if (!regex.test(text)) return;

        // Reset regex lastIndex for next use
        regex.lastIndex = 0;

        const fragment = document.createDocumentFragment();
        let lastIndex = 0;
        let match;

        while ((match = regex.exec(text)) !== null) {
            // Add text before match
            if (match.index > lastIndex) {
                fragment.appendChild(document.createTextNode(text.slice(lastIndex, match.index)));
            }
            // Add highlighted match
            const mark = document.createElement('mark');
            mark.className = 'search-highlight';
            mark.textContent = match[0];
            fragment.appendChild(mark);
            lastIndex = regex.lastIndex;
        }

        // Add remaining text
        if (lastIndex < text.length) {
            fragment.appendChild(document.createTextNode(text.slice(lastIndex)));
        }

        // Replace element content
        el.textContent = '';
        el.appendChild(fragment);
    },

    findCardElement(path) {
        // Can be a details (if it's a category) or a div (if it's a wildcard list)
        // Actually wildcard lists are div.bg-gray-700
        return document.querySelector(`div[data-path="${path}"]`);
    },

    toggleLoader(path, isLoading, streamText = null) {
        const card = this.findCardElement(path);
        if (!card) return;

        // Find the generate button specifically
        /** @type {HTMLButtonElement|null} */
        const btn = card.querySelector('.generate-btn');
        if (!btn) return;

        const loader = btn.querySelector('.loader');
        const text = btn.querySelector('.btn-text');

        if (isLoading) {
            btn.disabled = true;
            btn.classList.add('opacity-75', 'cursor-not-allowed');
            if (loader) loader.classList.remove('hidden');
            if (text) {
                text.classList.remove('hidden');
                // Start timer display
                const startTime = Date.now();
                text.textContent = '0.0s...';
                // @ts-ignore
                btn._timerInterval = setInterval(() => {
                    const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
                    if (streamText) {
                        // Show streaming text preview (truncated)
                        const preview = truncate(streamText, 20, 'start');
                        text.textContent = `${elapsed}s | ${preview}`;
                    } else {
                        text.textContent = `${elapsed}s...`;
                    }
                }, 100);
            }
        } else {
            btn.disabled = false;
            btn.classList.remove('opacity-75', 'cursor-not-allowed');
            if (loader) loader.classList.add('hidden');
            if (text) {
                text.classList.remove('hidden');
                text.textContent = 'Generate More';
            }
            // Clear timer
            // @ts-ignore
            if (btn._timerInterval) {
                // @ts-ignore
                clearInterval(btn._timerInterval);
                // @ts-ignore
                btn._timerInterval = null;
            }
        }
    },

    // Focus Mode / Breadcrumbs
    focusPath(path) {
        if (!path) {
            this.elements.breadcrumbs.classList.add('hidden');
            this.elements.container.classList.remove('focus-mode');
            // Show all top level
            this.elements.container.querySelectorAll('.category-item').forEach(el => el.classList.remove('hidden'));
            return;
        }

        // Hide all top level items not in path
        const rootKey = path.split('/')[0];
        this.elements.container.querySelectorAll('.category-item.level-0').forEach(el => {
            if (el.dataset.path !== rootKey) el.classList.add('hidden');
            else el.classList.remove('hidden');
        });

        this.renderBreadcrumbs(path);
        this.elements.breadcrumbs.classList.remove('hidden');

        // Expand all details along the path
        const parts = path.split('/');
        let currentPath = '';
        parts.forEach((part, index) => {
            currentPath += (index > 0 ? '/' : '') + part;
            // Search within container to avoid finding breadcrumb spans
            const el = this.elements.container.querySelector(`[data-path="${currentPath}"]`);
            if (el && el.tagName === 'DETAILS') {
                el.open = true;
            }
        });

        // Scroll to the target element
        const targetEl = this.elements.container.querySelector(`[data-path="${path}"]`);
        if (targetEl) {
            targetEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
    },

    renderBreadcrumbs(path) {
        if (!this.elements.breadcrumbs) return;

        const parts = path.split('/');
        let currentPath = '';
        let html = `<span class="breadcrumb-item font-semibold" data-path="">Home</span>`;

        parts.forEach((part, index) => {
            currentPath += (index > 0 ? '/' : '') + part;
            // Clean name
            const name = part.replace(/_/g, ' ');
            html += `<span class="breadcrumb-separator">/</span>`;
            if (index === parts.length - 1) {
                html += `<span class="breadcrumb-item text-indigo-400 font-bold" data-path="${currentPath}">${sanitize(name)}</span>`;
            } else {
                html += `<span class="breadcrumb-item" data-path="${currentPath}">${sanitize(name)}</span>`;
            }
        });

        this.elements.breadcrumbs.innerHTML = html;

        // Bind clicks just for this render
        this.elements.breadcrumbs.querySelectorAll('.breadcrumb-item').forEach(el => {
            el.onclick = () => {
                const targetPath = el.dataset.path;
                const event = new CustomEvent('request-focus-path', { detail: { path: targetPath } });
                document.dispatchEvent(event);
            };
        });
    },

    // Creation Methods (Copied & Adapted from wildcards.js)

    createCategoryElement(name, data, level, path, index = 0) {
        const element = document.createElement('details');
        element.className = `glass-panel glass-panel-hover rounded-lg mb-2 group level-${level} category-item accordion-details`; // Added glass classes and accordion-details

        // Remove old level tints if using glassmorphism, or keep them as subtle borders/accents
        if (level === 0) {
            element.classList.add(`category-tint-${(index % 10) + 1}`);
        }

        // Special styling for Template Zone (0_TEMPLATES)
        if (path === '0_TEMPLATES') {
            element.classList.add('template-zone');
        }

        element.dataset.path = path;
        element.draggable = true;

        element.innerHTML = this.getCategoryFolderHtml(name, data, path);

        // Render children into the new inner wrapper
        this.renderCategoryContent(element, data, path, level);

        return element;
    },

    renderCategoryContent(element, data, path, level) {
        // Wrapper check - create if missing (for initial structure)
        let contentWrapper = element.querySelector('.content-wrapper');

        // IMPORTANT: Check if we already have the accordion structure
        let accordionInner = element.querySelector('.accordion-inner');

        if (!accordionInner) {
            // Re-structure existing summary + content into accordion
            // But here we are likely building from fresh HTML in createCategoryElement
            // The getCategoryFolderHtml needs to provide the structure
        } else {
            contentWrapper = accordionInner; // Render into the inner div
        }

        if (!contentWrapper) return; // Should not happen if HTML is correct

        contentWrapper.innerHTML = '';

        let keys = Object.keys(data).filter(k => k !== 'instruction');
        const sortedKeys = this.sortKeys(keys, path);

        const leafNodes = [];
        const nonLeafNodes = [];

        for (const key of sortedKeys) {
            const childData = data[key];
            const childIsLeaf = childData && typeof childData === 'object' && Array.isArray(childData.wildcards);
            const childPath = `${path}/${key}`;

            if (childIsLeaf) {
                leafNodes.push(this.createWildcardCardElement(key, childData, level + 1, childPath));
            } else if (typeof childData === 'object' && childData !== null) {
                nonLeafNodes.push(this.createCategoryElement(key, childData, level + 1, childPath));
            }
        }

        nonLeafNodes.forEach(node => contentWrapper.appendChild(node));

        // Visual Separator for DnD
        const separator = document.createElement('div');
        separator.className = 'dnd-separator';
        separator.dataset.path = path; // The category path
        contentWrapper.appendChild(separator);

        const gridWrapper = document.createElement('div');
        gridWrapper.className = 'grid gap-2 w-full';
        gridWrapper.style.gridTemplateColumns = 'repeat(auto-fill, minmax(350px, 1fr))';
        leafNodes.forEach(node => gridWrapper.appendChild(node));

        // Placeholders
        gridWrapper.appendChild(this.createWildcardPlaceholder(path));

        contentWrapper.appendChild(this.createSubcategoryPlaceholder(path));
        contentWrapper.appendChild(gridWrapper);
    },

    createWildcardCardElement(name, data, level, path) {
        const element = document.createElement('div');
        element.className = `card-wildcard p-2 rounded-lg flex flex-col level-${level} wildcard-card`;
        element.dataset.path = path;
        element.draggable = true;
        element.innerHTML = this.getWildcardCardHtml(name, data, path);

        // Track resize for all boxes sync
        const chipContainer = element.querySelector('.chip-container');
        if (chipContainer && this._cardResizeObserver) {
            this._cardResizeObserver.observe(chipContainer);
        }

        return element;
    },

    updateCardContent(element, data, path) {
        // Targeted update for a card's internals (text, counts, chips) without replacing the element (which kills focus/drag)
        const countSpan = element.querySelector('.wildcard-count');
        if (countSpan) countSpan.textContent = `(${(data.wildcards || []).length})`;

        const chipContainer = element.querySelector('.chip-container');
        if (chipContainer) {
            // Re-render chips + add-chip-btn. Diffing individual chips is Overkill for V1, but better than full page re-render.
            const wildcards = data.wildcards || [];
            const chipsHtml = wildcards.length > 0
                ? wildcards.map((wc, i) => this.createChip(wc, i, path)).join('')
                : this.getEmptyListHtml();
            const addBtnHtml = `<button class="add-chip-btn chip chip-base text-xs px-1.5 py-0.5 rounded flex items-center gap-1 btn-action btn-green" title="Add new item">+</button>`;
            chipContainer.innerHTML = addBtnHtml + chipsHtml;
        }
    },

    getEmptyListHtml() {
        return `
            <span class="empty-state text-gray-500 italic text-xs select-none">No items yet</span>
        `;
    },

    getCategoryFolderHtml(name, data, path) {
        const isPinned = State.state.pinnedCategories && State.state.pinnedCategories.includes(path);
        const instruction = data.instruction || '';
        const isTemplateZone = path === '0_TEMPLATES';

        // Enhanced tooltip for template zone
        let tooltipText = instruction ? `${name.replace(/_/g, ' ')}: ${instruction}` : name.replace(/_/g, ' ');
        if (isTemplateZone) {
            tooltipText = 'Template Zone: Lists here use AI to generate __wildcard__ syntax templates combining your other categories';
        }

        // Badge for template zone
        const templateBadge = isTemplateZone
            ? '<span class="template-zone-badge">🏗️ Templates</span>'
            : '';

        return `
            <summary class="flex justify-between items-center p-2 cursor-pointer gap-2 group/catheader" title="${escapeHtml(tooltipText)}">
                <div class="flex items-center gap-2 flex-grow min-w-0">
                    <input type="checkbox" aria-label="Select category and all contents" title="Select category and all contents" class="category-batch-checkbox w-3.5 h-3.5 text-indigo-600 bg-gray-700 border-gray-500 rounded focus:ring-indigo-500 flex-shrink-0">
                    <h2 class="text-lg font-semibold text-accent select-none editable-wrapper flex-shrink-0"><span class="editable-name category-name outline-none rounded px-0.5" tabindex="0">${sanitize(name.replace(/_/g, ' '))}</span><span class="edit-icon">✏️</span></h2>${templateBadge}
                    <input type="text" 
                        class="custom-instructions-input editable-input text-sm text-gray-500 bg-transparent border-0 outline-none ml-2 flex-grow min-w-[100px] focus:text-gray-300 focus:bg-gray-800/50 rounded px-1 transition-colors truncate hidden sm:block cursor-pointer read-only:cursor-pointer" 
                        value="${escapeHtml(instruction)}"
                        placeholder="Add description..."
                        readonly>
                </div>
                <div class="flex items-center gap-1 ml-auto flex-shrink-0">
                    <div class="flex items-center gap-1 opacity-0 group-hover/catheader:opacity-100 transition-opacity duration-200">
                        <button class="pin-btn header-icon-btn text-yellow-400" title="${isPinned ? 'Unpin' : 'Pin'}">${isPinned ? '📌' : '📍'}</button>
                        <button class="delete-btn header-icon-btn text-red-400" title="Delete">🗑</button>
                    </div>
                    <span class="arrow-down transition-transform duration-300 text-accent text-sm">▼</span>
                </div>
            </summary>
            <!-- Accordion Wrapper for Animation -->
            <div class="accordion-wrapper">
                <div class="accordion-inner content-wrapper p-1 border-t border-gray-700/50 flex flex-col gap-1"></div>
            </div>
        `;
    },

    getWildcardCardHtml(name, data, path) {
        const parentPath = path.includes('/') ? path.substring(0, path.lastIndexOf('/')).replace(/\//g, ' > ').replace(/_/g, ' ') : 'Top Level';
        const instruction = data.instruction || '';
        const tooltipText = `Path: ${parentPath}${instruction ? ' | ' + instruction : ''}`;
        const isTemplateCard = path.startsWith('0_TEMPLATES');
        return `
            <!-- Compact Header: Title + Action Icons -->
            <div class="flex items-center gap-2 mb-1 group/header" title="${escapeHtml(tooltipText)}">
                <input type="checkbox" aria-label="Select list" title="Select list" class="card-batch-checkbox w-3.5 h-3.5 text-indigo-600 bg-gray-700 border-gray-500 rounded focus:ring-indigo-500 flex-shrink-0">
                <h3 class="font-bold text-sm text-gray-100 editable-wrapper flex-shrink-0"><span class="editable-name wildcard-name outline-none rounded px-0.5" tabindex="0">${sanitize(name.replace(/_/g, ' '))}</span><span class="edit-icon">✏️</span></h3>
                <input type="text" 
                    class="custom-instructions-input editable-input text-xs text-gray-500 bg-transparent border-0 outline-none flex-grow min-w-[50px] focus:text-gray-300 focus:bg-gray-800/50 rounded px-1 transition-colors truncate hidden sm:block cursor-pointer read-only:cursor-pointer" 
                    value="${escapeHtml(instruction)}"
                    placeholder="Add desc..." 
                    readonly>
                <span class="wildcard-count text-gray-500 text-xs flex-shrink-0">(${(data.wildcards || []).length})</span>
                <!-- Header Action Icons -->
                <div class="flex items-center gap-0.5 ml-auto header-actions opacity-0 group-hover/header:opacity-100 transition-opacity duration-200">
                    <button class="generate-btn header-icon-btn" title="${isTemplateCard ? 'Generate Templates' : 'Generate More'}">🎲<div class="loader hidden"></div></button>
                    <button class="copy-btn header-icon-btn hidden" title="Copy selected" data-original-title="Copy selected">📋</button>
                    <button class="batch-delete-btn header-icon-btn text-red-400 hidden" title="Delete Selected">🗑</button>
                    <button class="select-all-btn header-icon-btn" title="Select All">☑</button>
                    <button class="delete-btn header-icon-btn text-red-400" title="Delete Card">✕</button>
                </div>
            </div>
            <!-- Chips Container -->
            <div class="chip-container custom-scrollbar flex flex-wrap gap-1 card-folder rounded p-1 w-full border border-gray-600/50 overflow-y-auto resize-y items-start content-start" style="min-height: 1.5rem;">
                <button class="add-chip-btn chip chip-base text-xs px-1.5 py-0.5 rounded flex items-center gap-1 btn-action btn-green" title="Add new item to this list">+</button>
                ${(data.wildcards && data.wildcards.length > 0) ? data.wildcards.map((wc, i) => this.createChip(wc, i, path)).join('') : this.getEmptyListHtml()}
            </div>
            <!-- Hidden Add Input (revealed on + click) -->
            <div class="add-input-row hidden flex gap-1 mt-1">
                <input type="text" aria-label="New wildcard" placeholder="Add item (Enter)" class="add-wildcard-input flex-grow input-primary px-2 py-0.5 text-xs">
                <button class="add-wildcard-btn bg-indigo-600 hover:bg-indigo-700 text-white text-xs px-2 rounded" title="Confirm and add this item (or press Enter)">Add</button>
                <button class="cancel-add-btn text-gray-400 hover:text-white text-xs px-1" title="Cancel and close the input (or press Escape)">✕</button>
            </div>
        `;
    },

    createChip(wildcard, index, path = null) {
        let classes = "chip chip-base text-xs px-1.5 py-0.5 rounded flex items-center gap-1 whitespace-nowrap cursor-pointer select-none";

        // Highlight if newly added
        if (path && this._newlyAdded.has(path)) {
            const newItems = this._newlyAdded.get(path);
            if (newItems.has(wildcard)) {
                classes += " chip-new";
            }
        }

        return `<div class="${classes}" data-index="${index}" tabindex="0" role="checkbox" aria-checked="false" aria-label="Select ${escapeHtml(wildcard)}"><span class="editable-name chip-text outline-none rounded px-0.5" aria-label="Double-click to edit item">${sanitize(wildcard)}</span></div>`;
    },

    createPlaceholderCategory() {
        const div = document.createElement('div');
        div.className = 'placeholder-category card-folder rounded-lg shadow-md mt-4';
        div.innerHTML = `
            <div class="p-4 flex flex-wrap justify-between items-center gap-4">
                <div class="flex items-center gap-4">
                    <button id="add-category-placeholder-btn" class="add-category-btn btn-action btn-green py-2 px-4 rounded-md" aria-label="Add new top-level category" title="Create a new top-level category from scratch">+</button>
                    <h2 class="text-xl sm:text-2xl font-semibold text-accent">Add New Top-Level Category</h2>
                </div>
                <button id="suggest-toplevel-btn" class="btn-action btn-purple py-2 px-4 rounded-md" title="Let AI analyze your categories and suggest a new top-level group">Suggest</button>
            </div>`;
        return div;
    },
    createSubcategoryPlaceholder(parentPath) {
        const div = document.createElement('div');
        div.className = 'placeholder-subcategory p-2 rounded-lg flex items-center justify-between border border-dashed border-gray-600 hover:border-indigo-500 transition-colors mt-2 mb-2 bg-gray-800/30';
        div.dataset.parentPath = parentPath;
        div.innerHTML = `
            <div class="flex items-center gap-3">
                <button class="add-subcategory-btn btn-action btn-green py-1 px-3 rounded-md" aria-label="Add new subcategory" title="Create a new subfolder inside this category">+</button>
                <span class="text-gray-400 font-medium">Add new subcategory</span>
            </div>
            <button class="suggest-subcategory-btn btn-action btn-purple py-1 px-3 rounded-md" title="Get AI-powered suggestions for subcategories or wildcard lists based on this folder's theme">Suggest</button>
        `;
        return div;
    },
    createWildcardPlaceholder(parentPath) {
        const div = document.createElement('div');
        div.className = 'placeholder-wildcard p-2 rounded-lg flex items-center justify-between min-h-[50px] border border-dashed border-gray-600 hover:border-indigo-500 transition-colors bg-gray-700/20';
        div.dataset.parentPath = parentPath;
        div.innerHTML = `
            <div class="flex items-center gap-3">
                 <button class="add-wildcard-list-btn btn-action btn-green py-1 px-3 rounded-md" aria-label="Add new wildcard list" title="Create a new empty wildcard list inside this category">+</button>
                 <span class="text-gray-400 text-sm font-medium">Add list</span>
            </div>
            <button class="suggest-wildcard-list-btn btn-action btn-purple py-1 px-3 rounded-md" title="Let AI suggest new wildcard lists with themes that fit this category">Suggest</button>`;
        return div;
    },

    updateStats() {
        let categoryCount = 0;
        let wildcardCount = 0;
        const countData = (data) => {
            Object.keys(data).filter(k => k !== 'instruction').forEach(key => {
                const item = data[key];
                if (item.wildcards && Array.isArray(item.wildcards)) {
                    categoryCount++;
                    wildcardCount += item.wildcards.length;
                } else if (typeof item === 'object' && item !== null) {
                    countData(item);
                }
            });
        };
        countData(State.state.wildcards || {});
        // Update DOM
        if (document.getElementById('stat-categories')) {
            document.getElementById('stat-categories').textContent = String(categoryCount);
            document.getElementById('stat-wildcards').textContent = wildcardCount.toLocaleString();
        }
    },

    showNotification(message, isConfirmation = false, onConfirm = null, withInput = false, customButtons = null) {
        this.elements.dialogMessage.innerHTML = '';
        let inputElement = null;

        if (message.trim().startsWith('<')) {
            this.elements.dialogMessage.classList.remove('whitespace-pre-wrap');
            if (window.DOMPurify) {
                this.elements.dialogMessage.innerHTML = window.DOMPurify.sanitize(message);
            } else {
                // Fail closed: if DOMPurify fails to load, fall back to safe textContent
                this.elements.dialogMessage.textContent = message;
            }
        } else {
            this.elements.dialogMessage.classList.add('whitespace-pre-wrap');
            const p = document.createElement('p');
            p.textContent = message;
            this.elements.dialogMessage.appendChild(p);
        }

        if (withInput) {
            inputElement = document.createElement('input');
            inputElement.type = 'text';
            inputElement.className = 'bg-gray-900 border border-gray-600 rounded-md p-2 text-sm w-full mt-2';
            this.elements.dialogMessage.appendChild(inputElement);
            setTimeout(() => inputElement.focus(), 100);
        }

        this.elements.dialogConfirmButtons.classList.toggle('hidden', !isConfirmation && !customButtons);
        this.elements.dialogClose.classList.toggle('hidden', isConfirmation || !!customButtons);

        // Handle custom buttons
        if (customButtons) {
            this.elements.dialogConfirmButtons.innerHTML = '';
            customButtons.forEach(btn => {
                const b = document.createElement('button');
                b.textContent = btn.text;
                b.className = btn.class || 'bg-gray-600 hover:bg-gray-700 text-white font-bold py-2 px-4 rounded';
                b.onclick = btn.onClick;
                this.elements.dialogConfirmButtons.appendChild(b);
            });
        } else {
            // Restore default buttons if needed (they might have been removed)
            if (this.elements.dialogConfirmButtons.children.length === 0 || !this.elements.dialogConfirmButtons.contains(this.elements.dialogConfirm)) {
                this.elements.dialogConfirmButtons.innerHTML = '';
                this.elements.dialogConfirmButtons.appendChild(this.elements.dialogCancel);
                this.elements.dialogConfirmButtons.appendChild(this.elements.dialogConfirm);
            }

            this.elements.dialogConfirm.onclick = () => {
                this.elements.dialog.close('confirm');
                if (onConfirm) onConfirm(inputElement ? inputElement.value : null);
            };
            this.elements.dialogCancel.onclick = () => this.elements.dialog.close('cancel');
        }

        this.elements.dialogClose.onclick = () => this.elements.dialog.close('close');

        this.elements.dialog.showModal();

        // Enhancement #9: Auto-focus first input
        const firstInput = this.elements.dialog.querySelector('input:not([type="hidden"]), textarea, select');
        if (firstInput) {
            setTimeout(() => firstInput.focus(), 50);
        }
    },

    showHelp() {
        this.showNotification(`
<div class="text-left space-y-4 max-w-lg custom-scrollbar max-h-[70vh] overflow-y-auto pr-2">
    <section>
        <h3 class="text-xl font-bold text-indigo-300 flex items-center gap-2 mb-2">🚀 Getting Started</h3>
        <p class="text-xs text-gray-400 mb-3">Welcome to Wildcards Generator! This tool helps you manage and expand complex prompt libraries for AI image and text generation.</p>
        <ul class="list-none space-y-2 text-sm">
            <li class="flex items-start gap-2">
                <span class="text-indigo-400 mt-0.5">⚙️</span>
                <span><strong>API Setup:</strong> Click the gear icon to configure your AI provider (OpenRouter, Gemini, or Custom). You'll need an API key to use generation features.</span>
            </li>
            <li class="flex items-start gap-2">
                <span class="text-green-400 mt-0.5">📁</span>
                <span><strong>Organize:</strong> Click categories to expand them. You can drag and drop to reorder, nest categories, or move wildcards between lists.</span>
            </li>
            <li class="flex items-start gap-2">
                <span class="text-purple-400 mt-0.5">✨</span>
                <span><strong>AI Generation:</strong> Click the "Sparkle" button on any list to have the AI suggest new terms based on the existing ones.</span>
            </li>
        </ul>
    </section>

    <section class="border-t border-indigo-500/20 pt-3">
        <h3 class="text-lg font-bold text-indigo-300 flex items-center gap-2 mb-2">🧩 Templates & Automation</h3>
        <p class="text-xs text-gray-400 mb-2">The <code class="text-indigo-400">0_TEMPLATES</code> category is special. It powers the <strong>Hybrid Template System</strong>:</p>
        <ul class="text-sm text-gray-300 list-disc list-inside space-y-1">
            <li>Items here can use <code class="text-indigo-400">~~wildcard_name~~</code> syntax to reference other lists.</li>
            <li>Use the <strong>Analyze Categories</strong> button in settings to let AI tag your lists (e.g., "Subject", "Location").</li>
            <li>The system can then generate complex prompts by intelligently picking items from matching categories.</li>
        </ul>
    </section>

    <section class="border-t border-indigo-500/20 pt-3">
        <h3 class="text-lg font-bold text-indigo-300 mb-2">⌨️ Keyboard Shortcuts</h3>
        <div class="grid grid-cols-2 gap-2 text-sm bg-gray-900/40 rounded-lg p-3 border border-gray-800">
            <div><kbd class="px-2 py-1 bg-gray-700 rounded text-xs">Ctrl+S</kbd> <span class="text-gray-500 ml-1">Save info</span></div>
            <div><kbd class="px-2 py-1 bg-gray-700 rounded text-xs">Ctrl+Z</kbd> <span class="text-gray-500 ml-1">Undo</span></div>
            <div><kbd class="px-2 py-1 bg-gray-700 rounded text-xs">Ctrl+Y</kbd> <span class="text-gray-500 ml-1">Redo</span></div>
            <div><kbd class="px-2 py-1 bg-gray-700 rounded text-xs">Ctrl+F</kbd> <span class="text-gray-500 ml-1">Search</span></div>
            <div><kbd class="px-2 py-1 bg-gray-700 rounded text-xs">Ctrl+N</kbd> <span class="text-gray-500 ml-1">New Category</span></div>
            <div><kbd class="px-2 py-1 bg-gray-700 rounded text-xs">Escape</kbd> <span class="text-gray-500 ml-1">Collapse All</span></div>
            <div><kbd class="px-2 py-1 bg-gray-700 rounded text-xs">↑ / ↓</kbd> <span class="text-gray-500 ml-1">Navigate</span></div>
            <div><kbd class="px-2 py-1 bg-gray-700 rounded text-xs">?</kbd> <span class="text-gray-500 ml-1">Help</span></div>
        </div>
    </section>

    <section class="border-t border-indigo-500/20 pt-3">
        <h3 class="text-lg font-bold text-indigo-300 mb-2">💡 Pro Tips</h3>
        <ul class="text-sm text-gray-300 list-disc list-inside space-y-1">
            <li><strong>Double-click</strong> any title or item to rename it instantly.</li>
            <li>Use <strong>Dupe Finder</strong> (toolbar) to find and merge repeated entries across your collection.</li>
            <li><strong>Pin</strong> categories via their header to keep your most-used lists at the top.</li>
            <li>Export your collection as <strong>ZIP</strong> to get a portable structure ready for use in Stable Diffusion.</li>
        </ul>
    </section>
</div>
`);
    },

    /**
     * Show guidance dialog before API call
     * @param {string} title - Context title
     * @param {function({confirmed: boolean, guidance: string, count: number}): void} onResult
     */
    showGuidanceDialog(title, onResult) {
        if (!this.elements.guidanceDialog) {
            onResult({ confirmed: true, guidance: '', count: 20 });
            return;
        }

        const dialog = this.elements.guidanceDialog;
        const input = this.elements.guidanceInput;
        const countInput = this.elements.guidanceCount;
        const confirmBtn = this.elements.guidanceConfirmBtn;
        const cancelBtn = this.elements.guidanceCancelBtn;
        const closeBtn = this.elements.guidanceCloseBtn;
        const dontShowAgain = this.elements.guidanceDontShowAgain;

        // Reset state
        if (input) input.value = '';
        if (countInput) countInput.value = '20';
        if (dontShowAgain) dontShowAgain.checked = false;

        const handleConfirm = () => {
            const guidance = input ? input.value.trim() : '';
            const count = countInput ? parseInt(countInput.value) || 20 : 20;
            if (dontShowAgain && dontShowAgain.checked) {
                Config.SHOW_GUIDANCE_STEP = false;
                saveConfig();
            }
            cleanup();
            dialog.close();
            onResult({ confirmed: true, guidance, count });
        };

        const handleCancel = () => {
            cleanup();
            dialog.close();
            onResult({ confirmed: false, guidance: '', count: 20 });
        };

        const cleanup = () => {
            confirmBtn?.removeEventListener('click', handleConfirm);
            cancelBtn?.removeEventListener('click', handleCancel);
            closeBtn?.removeEventListener('click', handleCancel);
            input?.removeEventListener('keydown', handleKeydown);
        };

        const handleKeydown = (e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                handleConfirm();
            }
        };

        confirmBtn?.addEventListener('click', handleConfirm);
        cancelBtn?.addEventListener('click', handleCancel);
        closeBtn?.addEventListener('click', handleCancel);
        input?.addEventListener('keydown', handleKeydown);

        dialog.showModal();
        if (input) setTimeout(() => input.focus(), 50);
    },

    /**
     * Show dialog for selecting wildcard categories as template sources.
     * @param {Array<{path: string, name: string, topLevel: string}>} wildcardPaths
     * @param {function(string[], boolean): void} onConfirm - Callback with (selectedPaths, useAllTagged)
     */
    async showTemplateSourcesDialog(wildcardPaths, onConfirm) {
        let showHybridToggle = false;
        if (Config.USE_HYBRID_ENGINE) {
            try {
                const { TemplateEngine } = await import('./template-engine.js');
                const readiness = TemplateEngine.checkReadiness();
                if (readiness.canGenerate) {
                    showHybridToggle = true;
                }
            } catch (e) {
                console.warn('Failed to load TemplateEngine for readiness check', e);
            }
        }
        // Group by top-level category
        const grouped = {};
        wildcardPaths.forEach(item => {
            if (!grouped[item.topLevel]) grouped[item.topLevel] = [];
            grouped[item.topLevel].push(item);
        });

        const html = `
            <div class="space-y-3 max-w-lg">
                <div class="flex items-center gap-2">
                    <span class="text-2xl">🏗️</span>
                    <h3 class="text-xl font-bold text-white">Select Template Sources</h3>
                </div>
                <p class="text-xs text-gray-400">Choose wildcard categories to combine into templates:</p>
                
                ${showHybridToggle ? `
                <label class="flex items-center gap-2 mb-3 p-2 bg-purple-900/40 rounded border border-purple-700/50 cursor-pointer hover:bg-purple-900/60 transition-colors">
                    <input type="checkbox" id="tpl-use-all-tagged" checked class="w-4 h-4 text-purple-500 bg-gray-800 border-gray-600 rounded focus:ring-purple-500">
                    <div>
                        <span class="text-sm font-medium text-purple-200">Use all semantically-tagged categories</span>
                        <p class="text-xs text-gray-400">Hybrid engine will pick automatically from all active tags.</p>
                    </div>
                </label>
                <div id="tpl-selection-container" class="opacity-50 pointer-events-none transition-opacity">
                ` : '<div id="tpl-selection-container">'}
                
                <div class="flex gap-2 text-xs mb-2">
                    <button id="tpl-select-all" class="text-indigo-400 hover:text-indigo-300 hover:underline">Select All</button>
                    <span class="text-gray-600">|</span>
                    <button id="tpl-select-none" class="text-indigo-400 hover:text-indigo-300 hover:underline">Select None</button>
                </div>
                
                <div class="max-h-[50vh] overflow-y-auto space-y-1 custom-scrollbar pr-1">
                    ${Object.entries(grouped).map(([topLevel, items]) => `
                        <details class="bg-gray-800/50 rounded border border-gray-700" open>
                            <summary class="p-2 cursor-pointer text-sm font-medium flex items-center gap-2 hover:bg-gray-700/50">
                                <input type="checkbox" class="tpl-group-toggle w-4 h-4 text-indigo-600 bg-gray-700 border-gray-600 rounded" data-group="${sanitize(topLevel)}" checked>
                                <span>${sanitize(topLevel.replace(/_/g, ' '))}</span>
                                <span class="text-xs text-gray-500 ml-auto">(${items.length})</span>
                            </summary>
                            <div class="p-2 pt-0 space-y-1 max-h-40 overflow-y-auto custom-scrollbar">
                                ${items.map(item => `
                                    <label class="flex items-center gap-2 text-xs p-1 rounded hover:bg-gray-700/30 cursor-pointer">
                                        <input type="checkbox" class="tpl-path-cb w-3 h-3 text-indigo-600 bg-gray-700 border-gray-600 rounded" data-path="${sanitize(item.path)}" checked>
                                        <span class="truncate text-gray-300" title="${sanitize(item.path)}">${sanitize(item.name)}</span>
                                    </label>
                                `).join('')}
                            </div>
                        </details>
                    `).join('')}
                </div>
                </div> <!-- End tpl-selection-container -->
                
                <div class="text-xs text-gray-500 pt-2 border-t border-gray-700 flex justify-between">
                    <span><span id="tpl-count">${wildcardPaths.length}</span> categories selected</span>
                    <span class="text-indigo-400">Min: 2 required</span>
                </div>
            </div>
        `;

        // Define handleConfirm here so it can be passed to showNotification
        const handleConfirm = () => {
            const useAllToggle = this.elements.dialog.querySelector('#tpl-use-all-tagged');
            const useAllTagged = useAllToggle ? /** @type {HTMLInputElement} */ (useAllToggle).checked : false;

            // If using all tagged, we don't need to validate selection count
            if (useAllTagged) {
                onConfirm([], true);
                return;
            }

            const checkboxes = this.elements.dialog.querySelectorAll('.tpl-path-cb');
            const selectedPaths = Array.from(checkboxes)
                .filter(cb => /** @type {HTMLInputElement} */(cb).checked)
                .map(cb => /** @type {HTMLInputElement} */(cb).dataset.path || '');

            if (selectedPaths.length < 2) {
                this.showToast('Please select at least 2 categories', 'warning');
                return;
            }
            onConfirm(selectedPaths, false);
        };

        this.showNotification(html, false, null, false, [
            {
                text: 'Cancel',
                class: 'bg-gray-600 hover:bg-gray-700 text-white font-bold py-2 px-4 rounded',
                onClick: () => this.elements.dialog.close()
            },
            {
                text: 'Generate Templates',
                class: 'bg-indigo-600 hover:bg-indigo-700 text-white font-bold py-2 px-4 rounded',
                onClick: handleConfirm
            }
        ]);

        // Re-attach handlers since showNotification overwrites innerHTML
        // (Wait, showNotification renders the HTML passed to it. We need to attach listeners AFTER render)
        // Correction: showNotification implementation replaces innerHTML.
        // We need to attach listeners to the *newly created* elements inside the dialog.

        // Let's rely on the fact that showNotification executes synchronously for rendering? 
        // No, showNotification takes buttons array. The HTML string is the content.

        // We need to attach listeners AFTER showNotification
        setTimeout(() => {
            const dialog = this.elements.dialog;

            // Re-query elements inside dialog
            const newUseAllToggle = dialog.querySelector('#tpl-use-all-tagged');
            const newContainer = dialog.querySelector('#tpl-selection-container');
            const newSelectAllBtn = dialog.querySelector('#tpl-select-all');
            const newSelectNoneBtn = dialog.querySelector('#tpl-select-none');
            const newGroupToggles = dialog.querySelectorAll('.tpl-group-toggle');
            const newCheckboxes = dialog.querySelectorAll('.tpl-path-cb');
            const newCountEl = dialog.querySelector('#tpl-count');

            // Initialize Toggle Logic if present
            if (newUseAllToggle && newContainer) {
                newUseAllToggle.addEventListener('change', (e) => {
                    const checked = /** @type {HTMLInputElement} */ (e.target).checked;
                    if (checked) {
                        newContainer.classList.add('opacity-50', 'pointer-events-none');
                    } else {
                        newContainer.classList.remove('opacity-50', 'pointer-events-none');
                    }
                    // We don't have easy access to updateCount here without duplicating logic
                    // logic is simple enough to duplicate or ignore visual validation for counting
                });
            }

            // Restore selection logic
            const updateCountRef = () => {
                const count = Array.from(newCheckboxes).filter(cb => /** @type {HTMLInputElement} */(cb).checked).length;
                if (newCountEl) newCountEl.textContent = String(count);
            };

            newSelectAllBtn?.addEventListener('click', () => {
                newCheckboxes.forEach(cb => /** @type {HTMLInputElement} */(cb).checked = true);
                newGroupToggles.forEach(cb => /** @type {HTMLInputElement} */(cb).checked = true);
                updateCountRef();
            });

            newSelectNoneBtn?.addEventListener('click', () => {
                newCheckboxes.forEach(cb => /** @type {HTMLInputElement} */(cb).checked = false);
                newGroupToggles.forEach(cb => /** @type {HTMLInputElement} */(cb).checked = false);
                updateCountRef();
            });

            newGroupToggles.forEach(toggle => {
                toggle.addEventListener('change', (e) => {
                    const group = /** @type {HTMLInputElement} */(e.target).dataset.group;
                    const checked = /** @type {HTMLInputElement} */(e.target).checked;
                    // Or find by DOM structure if easier, but path matching is safer
                    // Actually, grouped rendering structure makes it easy:
                    const details = toggle.closest('details');
                    const cbs = details?.querySelectorAll('.tpl-path-cb');
                    cbs?.forEach(cb => /** @type {HTMLInputElement} */(cb).checked = checked);
                    updateCountRef();
                });
            });

            newCheckboxes.forEach(cb => {
                cb.addEventListener('change', updateCountRef);
            });

        }, 0);
    },

    saveAllSettings() {
        if (!this.elements.settingsDialog) return;
        const inputs = this.elements.settingsDialog.querySelectorAll('input, select, textarea');
        inputs.forEach(el => {
            el.dispatchEvent(new Event('change', { bubbles: true }));
        });
        UI.showToast('Settings saved', 'success');
    },

    /**
     * Shows a toast notification.
     * @param {string} message - Message to display
     * @param {string} type - Toast type ('success', 'error', 'info', 'warning')
     * @param {number} duration - Duration in ms (0 for persistent)
     * @returns {HTMLElement} The toast element
     */
    showToast(message, type = 'info', duration = 3000) {
        const toast = document.createElement('div');
        toast.className = `toast ${type}`;

        // Structured content for toast
        if (type === 'info' && duration === 0) {
            const loader = document.createElement('div');
            loader.className = 'loader-small';
            toast.appendChild(loader);
        }

        const msgSpan = document.createElement('span');
        msgSpan.className = 'toast-message';
        msgSpan.textContent = message;
        toast.appendChild(msgSpan);

        // Check if a dialog is open - if so, render toast inside it for visibility
        const openDialog = document.querySelector('dialog[open]');
        if (openDialog) {
            // Find or create a toast container inside the dialog
            let dialogToastContainer = openDialog.querySelector('.dialog-toast-container');
            if (!dialogToastContainer) {
                dialogToastContainer = document.createElement('div');
                dialogToastContainer.className = 'dialog-toast-container toast-container';
                dialogToastContainer.setAttribute('aria-live', 'polite');
                openDialog.appendChild(dialogToastContainer);
            }
            dialogToastContainer.appendChild(toast);
        } else {
            this.elements.toastContainer.appendChild(toast);
        }

        if (duration > 0) {
            setTimeout(() => {
                toast.classList.add('fade-out');
                setTimeout(() => toast.remove(), 300);
            }, duration);
        }

        return toast;
    },

    showConfirmDialog(title, message, options = {}) {
        return new Promise((resolve) => {
            const { confirmText = 'Confirm', cancelText = 'Cancel', danger = false, rememberKey = null } = options;

            // Check for remembered choice (only if 'rememberKey' is provided)
            if (rememberKey && localStorage.getItem(rememberKey) === 'true') {
                resolve(true);
                return;
            }

            const dialog = document.createElement('dialog');
            dialog.className = 'confirm-dialog bg-gray-800 rounded-lg p-0 shadow-xl border border-gray-700 max-w-sm w-full backdrop:bg-black/50 backdrop:backdrop-blur-sm';

            // Build header
            const headerDiv = document.createElement('div');
            headerDiv.className = 'p-4 border-b border-gray-700/50';
            const h3 = document.createElement('h3');
            h3.className = 'text-lg font-bold text-gray-100';
            h3.textContent = title;
            headerDiv.appendChild(h3);

            // Build body
            const bodyDiv = document.createElement('div');
            bodyDiv.className = 'p-4 text-gray-300 text-sm';
            const p = document.createElement('p');
            p.className = 'whitespace-pre-wrap';
            p.textContent = message;
            bodyDiv.appendChild(p);

            if (rememberKey) {
                const label = document.createElement('label');
                label.className = 'flex items-center gap-2 mt-4 cursor-pointer text-gray-400 hover:text-gray-300 select-none';
                const input = document.createElement('input');
                input.type = 'checkbox';
                input.id = 'confirm-remember-choice';
                input.className = 'w-3.5 h-3.5 bg-gray-700 border-gray-600 rounded text-indigo-500 focus:ring-indigo-500';
                const span = document.createElement('span');
                span.textContent = "Don't ask again";
                label.appendChild(input);
                label.appendChild(span);
                bodyDiv.appendChild(label);
            }

            // Build footer
            const footerDiv = document.createElement('div');
            footerDiv.className = 'p-3 bg-gray-900/50 flex justify-end gap-2 rounded-b-lg';
            const cancelBtn = document.createElement('button');
            cancelBtn.className = 'px-3 py-1.5 rounded text-sm text-gray-400 hover:text-white hover:bg-gray-700 transition-colors';
            cancelBtn.id = 'btn-cancel';
            cancelBtn.textContent = cancelText;
            const confirmBtn = document.createElement('button');
            confirmBtn.className = `px-3 py-1.5 rounded text-sm font-medium text-white ${danger ? 'bg-red-600 hover:bg-red-700' : 'bg-indigo-600 hover:bg-indigo-700'} transition-colors`;
            confirmBtn.id = 'btn-confirm';
            confirmBtn.textContent = confirmText;
            footerDiv.appendChild(cancelBtn);
            footerDiv.appendChild(confirmBtn);

            dialog.appendChild(headerDiv);
            dialog.appendChild(bodyDiv);
            dialog.appendChild(footerDiv);

            document.body.appendChild(dialog);
            dialog.showModal();

            const handleClose = (result) => {
                if (rememberKey) {
                    const remember = /** @type {HTMLInputElement} */ (dialog.querySelector('#confirm-remember-choice'))?.checked;
                    // Only save if action was confirmed and "don't ask again" was checked
                    if (result && remember) {
                        localStorage.setItem(rememberKey, 'true');
                    }
                }

                dialog.close();
                dialog.remove();
                resolve(result);
            };



            cancelBtn.addEventListener('click', () => handleClose(false));
            confirmBtn.addEventListener('click', () => handleClose(true));

            dialog.addEventListener('cancel', () => handleClose(false)); // Handle Escape key

            // Focus confirm button by default for quick action
            // @ts-ignore
            confirmBtn.focus();
        });
    },

    populateModelList(provider, models) {
        if (provider !== 'openrouter') return; // Currently only robustly supporting OpenRouter

        State.state.availableModels = models; // Cache raw models
        this.filterAndRenderModels(provider);
    },

    filterAndRenderModels(provider) {
        const models = State.state.availableModels || [];
        const datalist = document.getElementById(`${provider}-model-list`);
        if (!datalist) return;

        const freeOnly = /** @type {HTMLInputElement|null} */ (document.getElementById(`${provider}-free-only`))?.checked;
        const jsonOnly = /** @type {HTMLInputElement|null} */ (document.getElementById(`${provider}-json-only`))?.checked;

        datalist.innerHTML = '';

        const filtered = models.filter(m => {
            // Check Free
            if (freeOnly) {
                const pricing = m.pricing;
                // OpenRouter pricing is string. "0" or "0.0" usually.
                const isFree = pricing &&
                    (parseFloat(pricing.prompt) === 0) &&
                    (parseFloat(pricing.completion) === 0);
                if (!isFree) return false;
            }

            // Check JSON
            if (jsonOnly) {
                // Check supported_parameters
                /*
                  Example m structure:
                  {
                    id: "openai/gpt-3.5-turbo",
                    supported_parameters: ["response_format", ...],
                    ...
                  }
                */
                // Some models might not have the field populated, assume false then.
                const supportsJson = m.supported_parameters && m.supported_parameters.includes('response_format');
                if (!supportsJson) return false;
            }
            return true;
        });

        // Sort: Free ones first? Or just alphabetical?
        filtered.sort((a, b) => a.id.localeCompare(b.id));

        filtered.forEach(m => {
            const option = document.createElement('option');
            option.value = m.id;
            // Removed secondary text label for cleaner UI as requested
            datalist.appendChild(option);
        });

        // Update count helper?
        const loadingInd = document.getElementById(`${provider}-model-loading-indicator`);
        if (filtered.length === 0 && models.length > 0) {
            loadingInd.textContent = `0 models (Hidden by filters)`;
            loadingInd.classList.remove('text-green-400');
            loadingInd.classList.add('text-orange-400');
        } else {
            loadingInd.textContent = `${filtered.length} models available`;
            loadingInd.classList.remove('text-orange-400');
            loadingInd.classList.add('text-green-400');
        }
        loadingInd.classList.remove('hidden', 'animate-pulse');
    },

    /**
     * Update the status badge next to a prompt textarea
     * @param {string} textareaId - ID of the textarea element
     * @param {string} configKey - Config key to check (CUSTOM_SYSTEM_PROMPT or CUSTOM_SUGGEST_PROMPT)
     */
    updatePromptStatusBadge(textareaId, configKey) {
        const textarea = document.getElementById(textareaId);
        if (!textarea) return;

        const wrapper = textarea.closest('.prompt-field-wrapper');
        if (!wrapper) return;

        const badge = wrapper.querySelector('.prompt-status-badge');
        const resetBtn = wrapper.querySelector('.reset-prompt-btn');

        if (!badge) return;

        const usingDefault = isUsingDefault(configKey);

        if (usingDefault) {
            badge.textContent = 'Default';
            badge.classList.remove('badge-custom');
            badge.classList.add('badge-default');
            if (resetBtn) resetBtn.classList.add('hidden');
        } else {
            badge.textContent = 'Custom';
            badge.classList.remove('badge-default');
            badge.classList.add('badge-custom');
            if (resetBtn) resetBtn.classList.remove('hidden');
        }
    },

    /**
     * Handle reset button click for prompts
     * @param {string} promptType - 'system' or 'suggest'
     */
    handleResetPrompt(promptType) {
        const textareaId = promptType === 'system' ? 'global-prompt' : 'suggestion-prompt';
        const configKey = promptType === 'system' ? 'CUSTOM_SYSTEM_PROMPT' : 'CUSTOM_SUGGEST_PROMPT';

        resetToDefault(configKey);

        /** @type {HTMLTextAreaElement|null} */
        // @ts-ignore
        const textarea = document.getElementById(textareaId);
        if (textarea) {
            textarea.value = getEffectivePrompt(promptType);
        }

        this.updatePromptStatusBadge(textareaId, configKey);
        this.showToast('Reset to default', 'info');
    },

    /**
    * Show the Clean Up Duplicates dialog (accessed from Dupe Finder bar)
    * @param {Array} duplicates - List of duplicate objects
    */
    showCleanDuplicatesDialog(duplicates) {
        const totalOccurrences = duplicates.reduce((sum, d) => sum + d.count, 0);

        // Build the main dialog content with all cleanup strategies
        const message = `
            <div class="text-left space-y-4">
<div class="flex items-center justify-between">
    <h3 class="text-xl font-bold text-white">🧹 Clean Up Duplicates</h3>
    <span class="bg-red-900/50 text-red-200 text-xs px-2 py-1 rounded border border-red-800">${duplicates.length} conflicts / ${totalOccurrences} items</span>
</div>

<p class="text-gray-400 text-sm">Choose which duplicate to keep when conflicts occur:</p>

<div class="p-3 bg-gray-800/50 rounded-lg border border-gray-700 space-y-3">
    <!-- Path-based strategies -->
    <div class="space-y-2">
        <span class="text-xs text-gray-500 uppercase tracking-wider">By Category Depth</span>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <button id="dupe-clean-shortest" class="text-left px-3 py-2 bg-gray-700 hover:bg-gray-600 rounded text-sm text-gray-200 transition-colors flex justify-between items-center group" title="Keep duplicates in top-level categories (shorter path = less nested)">
                <span>Keep <span class="text-green-400 font-semibold">Shortest Path</span></span>
                <span class="opacity-0 group-hover:opacity-100 text-xs text-gray-400">Top-level</span>
            </button>
            <button id="dupe-clean-longest" class="text-left px-3 py-2 bg-gray-700 hover:bg-gray-600 rounded text-sm text-gray-200 transition-colors flex justify-between items-center group" title="Keep duplicates in deeply nested categories (longer path = more specific)">
                <span>Keep <span class="text-purple-400 font-semibold">Longest Path</span></span>
                <span class="opacity-0 group-hover:opacity-100 text-xs text-gray-400">Most nested</span>
            </button>
        </div>
    </div>
    
    <!-- Traversal-based strategies -->
    <div class="space-y-2 border-t border-gray-700 pt-3">
        <span class="text-xs text-gray-500 uppercase tracking-wider">By Traversal Order</span>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <button id="dupe-clean-first" class="text-left px-3 py-2 bg-gray-700 hover:bg-gray-600 rounded text-sm text-gray-200 transition-colors flex justify-between items-center group" title="Keep the first occurrence found when scanning the tree top-to-bottom">
                <span>Keep <span class="text-blue-400 font-semibold">First Occurrence</span></span>
                <span class="opacity-0 group-hover:opacity-100 text-xs text-gray-400">1st found</span>
            </button>
            <button id="dupe-clean-last" class="text-left px-3 py-2 bg-gray-700 hover:bg-gray-600 rounded text-sm text-gray-200 transition-colors flex justify-between items-center group" title="Keep the last occurrence found when scanning the tree top-to-bottom">
                <span>Keep <span class="text-cyan-400 font-semibold">Last Occurrence</span></span>
                <span class="opacity-0 group-hover:opacity-100 text-xs text-gray-400">Last found</span>
            </button>
        </div>
    </div>
    
    <!-- AI-powered strategy -->
    <div class="space-y-2 border-t border-gray-700 pt-3">
        <span class="text-xs text-gray-500 uppercase tracking-wider">AI-Powered</span>
        <button id="dupe-clean-ai" class="w-full text-left px-3 py-2 bg-gradient-to-r from-yellow-600/20 to-orange-600/20 hover:from-yellow-600/30 hover:to-orange-600/30 border border-yellow-700/50 rounded text-sm text-gray-200 transition-colors flex justify-between items-center group" title="Let AI analyze category names and decide which one best represents each wildcard">
            <span class="flex items-center gap-2">
                <span>🤖</span>
                <span>AI <span class="text-yellow-400 font-semibold">Smart Pick</span></span>
            </span>
            <span class="flex items-center gap-2">
                <span class="opacity-0 group-hover:opacity-100 text-xs text-gray-400">Semantic match</span>
            </span>
        </button>
        
        <!-- AI Progress Display -->
        <div id="ai-progress-container" class="hidden bg-gray-900/50 rounded p-3 border border-gray-700 space-y-2" aria-live="polite" aria-atomic="true">
            <div class="flex items-center justify-between text-sm">
                <span class="text-gray-300 flex items-center gap-2">
                    <div class="loader-small"></div>
                    <span>Analyzing duplicates...</span>
                </span>
                <span id="ai-progress-eta" class="text-yellow-400 font-mono text-xs">ETA: --</span>
            </div>
            <div class="w-full bg-gray-700 rounded-full h-2">
                <div id="ai-progress-bar" class="bg-gradient-to-r from-yellow-500 to-orange-500 h-2 rounded-full transition-all duration-300" style="width: 0%"></div>
            </div>
            <div class="flex justify-between text-xs text-gray-400">
                <span id="ai-progress-count">0 / ${duplicates.length} wildcards</span>
                <span id="ai-progress-rate">-- wildcards/sec</span>
            </div>
        </div>
        
        <!-- AI Settings Dropdown -->
        <details class="bg-gray-900/50 rounded border border-gray-700">
            <summary class="p-2 cursor-pointer text-xs text-gray-400 hover:text-gray-300 select-none flex justify-between items-center">
                <span>⚙️ AI Settings</span>
                <span class="text-gray-600">▼</span>
            </summary>
            <div class="p-3 pt-1 grid grid-cols-3 gap-3 border-t border-gray-700">
                <div>
                    <label class="block text-xs text-gray-400 mb-1" title="Duplicates per API call">Batch</label>
                    <input type="number" id="ai-batch-size" class="w-full bg-gray-800 border border-gray-600 rounded px-2 py-1 text-xs text-white" min="1" max="50" value="10">
                </div>
                <div>
                    <label class="block text-xs text-gray-400 mb-1" title="Concurrent API calls">Parallel</label>
                    <input type="number" id="ai-parallel" class="w-full bg-gray-800 border border-gray-600 rounded px-2 py-1 text-xs text-white" min="1" max="10" value="1">
                </div>
                <div>
                    <label class="block text-xs text-gray-400 mb-1" title="Delay between batches (ms)">Cooldown</label>
                    <input type="number" id="ai-cooldown" class="w-full bg-gray-800 border border-gray-600 rounded px-2 py-1 text-xs text-white" min="0" max="10000" step="100" value="0">
                </div>
            </div>
        </details>
    </div>
</div>

<details class="bg-gray-900/50 rounded-lg border border-gray-800">
    <summary class="p-2 cursor-pointer text-gray-400 hover:text-gray-300 text-sm font-medium select-none">
        View Duplicate List (${duplicates.length})
    </summary>
    <div class="p-2 pt-0 max-h-40 overflow-y-auto custom-scrollbar">
        <ul class="space-y-1 text-sm">
            ${duplicates.map(d => `
                <li class="flex justify-between items-start py-1 border-b border-gray-800 last:border-0">
                    <span class="text-gray-300 font-mono text-xs bg-gray-800 px-1 rounded">"${d.normalized}"</span>
                    <span class="text-gray-500 text-xs text-right whitespace-nowrap ml-2">${d.count} locs</span>
                </li>
            `).join('')}
        </ul>
    </div>
</details>
</div>
    `;

        this.showNotification(message, false, null, false);

        // Bind actions
        setTimeout(() => {
            // Path-based
            document.getElementById('dupe-clean-shortest')?.addEventListener('click', () => {
                this.handleCleanDuplicates(duplicates, 'shortest-path');
            });
            document.getElementById('dupe-clean-longest')?.addEventListener('click', () => {
                this.handleCleanDuplicates(duplicates, 'longest-path');
            });
            // Traversal-based
            document.getElementById('dupe-clean-first')?.addEventListener('click', () => {
                this.handleCleanDuplicates(duplicates, 'keep-first');
            });
            document.getElementById('dupe-clean-last')?.addEventListener('click', () => {
                this.handleCleanDuplicates(duplicates, 'keep-last');
            });
            // AI-powered
            document.getElementById('dupe-clean-ai')?.addEventListener('click', () => {
                this.handleCleanDuplicates(duplicates, 'ai-smart');
            });
        }, 100);
    },

    // Keep legacy name for backwards compatibility
    showCheckDuplicatesDialog(duplicates) {
        this.showCleanDuplicatesDialog(duplicates);
    },

    async handleCleanDuplicates(duplicates, strategy) {
        if (strategy === 'ai-smart') {
            // Show progress UI
            const progressContainer = document.getElementById('ai-progress-container');
            const progressBar = document.getElementById('ai-progress-bar');
            const progressCount = document.getElementById('ai-progress-count');
            const progressEta = document.getElementById('ai-progress-eta');
            const progressRate = document.getElementById('ai-progress-rate');
            const aiBtn = document.getElementById('dupe-clean-ai');

            if (progressContainer) progressContainer.classList.remove('hidden');
            if (aiBtn) /** @type {HTMLButtonElement} */ (aiBtn).disabled = true;

            let startTime = Date.now();

            try {
                // Get settings from inline inputs (fallback to old config ids)
                const batchSize = parseInt(/** @type {HTMLInputElement} */(document.getElementById('ai-batch-size'))?.value) ||
                    parseInt(/** @type {HTMLInputElement} */(document.getElementById('config-ai-batch-size'))?.value) || 10;
                const parallelRequests = parseInt(/** @type {HTMLInputElement} */(document.getElementById('ai-parallel'))?.value) ||
                    parseInt(/** @type {HTMLInputElement} */(document.getElementById('config-ai-parallel'))?.value) || 1;
                const cooldownMs = parseInt(/** @type {HTMLInputElement} */(document.getElementById('ai-cooldown'))?.value) ||
                    parseInt(/** @type {HTMLInputElement} */(document.getElementById('config-ai-cooldown'))?.value) || 0;

                // Import API and call AI
                const { Api } = await import('./api.js');
                const aiDecisions = await Api.pickBestCategoryForDuplicates(
                    duplicates,
                    { batchSize, parallelRequests, cooldownMs },
                    (progress) => {
                        const { processed, total } = progress;
                        const elapsed = (Date.now() - startTime) / 1000;
                        const rate = processed / elapsed;
                        const remaining = total - processed;
                        const etaSeconds = rate > 0 ? Math.ceil(remaining / rate) : 0;
                        const pct = Math.round((processed / total) * 100);

                        // Update progress UI
                        if (progressBar) progressBar.style.width = `${pct}%`;
                        if (progressCount) progressCount.textContent = `${processed} / ${total} wildcards`;
                        if (progressRate) progressRate.textContent = `${rate.toFixed(1)} wildcards/sec`;
                        if (progressEta) {
                            if (etaSeconds > 60) {
                                progressEta.textContent = `ETA: ${Math.ceil(etaSeconds / 60)}m ${etaSeconds % 60}s`;
                            } else {
                                progressEta.textContent = `ETA: ${etaSeconds}s`;
                            }
                        }
                    }
                );

                const removed = State.cleanDuplicates(duplicates, 'ai-smart', aiDecisions);
                this.elements.dialog.close();

                if (removed > 0) {
                    UI.showToast(`AI cleaned up ${removed} duplicates.`, 'success');
                } else {
                    UI.showToast('No duplicates removed (AI may have had issues).', 'info');
                }
            } catch (error) {
                console.error('AI cleanup failed:', error);
                UI.showToast(`AI cleanup failed: ${error.message}`, 'error');
                if (progressContainer) progressContainer.classList.add('hidden');
                if (aiBtn) /** @type {HTMLButtonElement} */ (aiBtn).disabled = false;
            }
        } else {
            // Synchronous strategies
            const removed = State.cleanDuplicates(duplicates, strategy);
            this.elements.dialog.close();

            if (removed > 0) {
                UI.showToast(`Cleaned up ${removed} duplicates.`, 'success');
            } else {
                UI.showToast('No duplicates removed.', 'info');
            }
        }
    },

    highlightDuplicates(duplicates) {
        if (!duplicates || duplicates.length === 0) return;

        const duplicateMap = new Set(duplicates.map(d => d.normalized));
        const chips = document.querySelectorAll('.chip');
        let count = 0;

        chips.forEach(chip => {
            const nameEl = chip.querySelector('.editable-name');
            if (nameEl) {
                const text = nameEl.textContent?.toLowerCase().trim();
                if (text && duplicateMap.has(text)) {
                    chip.classList.add('chip-duplicate');
                    count++;
                }
            }
        });

        // Also highlight in mindmap view if active
        import('./modules/mindmap.js').then(({ Mindmap }) => {
            if (Mindmap.currentView === 'mindmap' || Mindmap.currentView === 'dual') {
                const mindmapCount = Mindmap.highlightDuplicates(duplicates);
                if (mindmapCount) {
                    count += mindmapCount;
                }
            }
        }).catch(() => {
            // Mindmap module not available, ignore
        });

        UI.showToast(`Highlighted ${count} occurrences`, 'success');
    },

    filterToDuplicates(duplicates) {
        if (!duplicates || duplicates.length === 0) return;

        const paths = new Set();
        for (const d of duplicates) {
            for (const loc of d.locations) {
                paths.add(loc.path);
            }
        }

        // Check if we're in mindmap view
        import('./modules/mindmap.js').then(({ Mindmap }) => {
            if (Mindmap.currentView === 'mindmap') {
                // In mindmap view, use mindmap's filter functionality
                Mindmap.filterToDuplicates(duplicates);
            } else {
                // In list view, filter the cards as before
                this._filterListToDuplicates(paths, duplicates);
            }
        }).catch(() => {
            // Fallback if mindmap module not available
            this._filterListToDuplicates(paths, duplicates);
        });
    },

    /**
     * Internal method to filter list view to duplicates
     * @param {Set<string>} paths - Set of paths with duplicates
     * @param {Array} duplicates - The duplicates array
     */
    _filterListToDuplicates(paths, duplicates) {
        // Pre-calculate details map to avoid DOM querying inside loop
        /** @type {Map<string, HTMLDetailsElement>} */
        const detailsMap = new Map();
        document.querySelectorAll('details[data-path]').forEach(details => {
            if (details instanceof HTMLDetailsElement && details.dataset.path) {
                detailsMap.set(details.dataset.path, details);
            }
        });

        // Hide all cards first
        document.querySelectorAll('.wildcard-card').forEach(card => {
            const path = /** @type {HTMLElement} */ (card).dataset.path;
            if (!path) return;

            if (paths.has(path)) {
                card.classList.remove('hidden');
                card.classList.add('duplicate-focus');

                // Expand parents
                const parts = path.split('/');
                let currentPath = '';
                parts.forEach((part, i) => {
                    currentPath += (i > 0 ? '/' : '') + part;
                    const details = detailsMap.get(currentPath);
                    if (details) details.open = true;
                });
            } else {
                card.classList.add('hidden');
            }
        });

        this.highlightDuplicates(duplicates);
        this._showFilterExitButton();
        UI.showToast(`Filtered to ${paths.size} lists with duplicates`, 'success');
    },

    /**
     * Enter Duplicate Finder Mode
     * - Forces Show Wildcards ON
     * - Highlights duplicates
     * - Filters to show only categories with duplicates
     * - Shows floating bar with Clean Up + Exit buttons
     */
    enterDupeFinderMode() {
        const { duplicates } = State.findDuplicates();

        if (duplicates.length === 0) {
            UI.showToast('No duplicates found! Your data is clean.', 'success');
            return;
        }

        // Force Show Wildcards ON (required to see duplicates)
        import('./modules/mindmap.js').then(({ Mindmap }) => {
            Mindmap.forceShowWildcards();

            // Apply filter (which also applies highlighting)
            this.filterToDuplicates(duplicates);
        }).catch(() => {
            // Fallback if mindmap module not available - just filter list view
            const paths = new Set();
            for (const d of duplicates) {
                for (const loc of d.locations) {
                    paths.add(loc.path);
                }
            }
            this._filterListToDuplicates(paths, duplicates);
        });

        UI.showToast(`Dupe Finder: ${duplicates.length} duplicate values found`, 'info');
    },

    _showFilterExitButton() {
        // Remove existing bar if any
        this._hideFilterExitButton();

        // Create floating bar with Clean Up + Exit buttons
        const bar = document.createElement('div');
        bar.id = 'dupe-finder-bar';
        bar.className = 'dupe-finder-bar';
        bar.innerHTML = `
            <button id="clean-duplicates-btn" class="btn-clean">
                <svg class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                </svg>
                🧹 Clean Duplicates
            </button>
            <button id="exit-dupe-finder-btn" class="btn-exit">
                <svg class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12" />
                </svg>
                Exit Dupe Finder
            </button>
        `;

        // Wire up buttons
        bar.querySelector('#clean-duplicates-btn')?.addEventListener('click', () => {
            const { duplicates } = State.findDuplicates();
            this.showCleanDuplicatesDialog(duplicates);
        });

        bar.querySelector('#exit-dupe-finder-btn')?.addEventListener('click', () => {
            this.clearDuplicateHighlights();
        });

        // Add to the container
        const container = document.getElementById('wildcard-container')?.parentElement;
        if (container) {
            // Ensure the container can position the bar
            if (getComputedStyle(container).position === 'static') {
                container.style.position = 'relative';
            }
            container.appendChild(bar);
        }
    },

    /**
     * Hide the Dupe Finder bar
     */
    _hideFilterExitButton() {
        const bar = document.getElementById('dupe-finder-bar');
        if (bar) bar.remove();
        // Also remove legacy button if present
        const btn = document.getElementById('exit-filter-btn');
        if (btn) btn.remove();
    },

    clearDuplicateHighlights() {
        document.querySelectorAll('.chip-duplicate').forEach(el => el.classList.remove('chip-duplicate'));
        document.querySelectorAll('.duplicate-focus').forEach(el => el.classList.remove('duplicate-focus'));

        // Hide the filter exit button
        this._hideFilterExitButton();

        // Clear mindmap highlights too
        import('./modules/mindmap.js').then(({ Mindmap }) => {
            Mindmap.clearDuplicateHighlights();
        }).catch(() => {
            // Mindmap module not available, ignore
        });

        // Restore visibility (simple reset search like behavior)
        const searchInput = /** @type {HTMLInputElement} */ (document.getElementById('search-wildcards'));
        if (searchInput && searchInput.value) {
            this.handleSearch(searchInput.value);
        } else {
            document.querySelectorAll('.wildcard-card.hidden').forEach(el => el.classList.remove('hidden'));
        }

        UI.showToast('Cleared highlights', 'info');
    },

    /**
     * Toggle the overflow menu visibility
     * @param {boolean} show - true to show, false to hide
     */
    toggleOverflowMenu(show) {
        if (!this.elements.overflowMenuDropdown) return;
        if (show) {
            this.elements.overflowMenuDropdown.classList.remove('hidden');
        } else {
            this.elements.overflowMenuDropdown.classList.add('hidden');
        }
    }
};

