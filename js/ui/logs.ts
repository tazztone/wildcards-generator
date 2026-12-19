import { Config, saveConfig } from '../config.js';
import { Logger, type RequestLogEntry } from '../logger.js';
import { escapeHtml, truncate } from '../utils.js';
import type { ConfirmDialogOptions, ToastType } from './dialogs.js';

export interface LogUiContext {
    renderedLogsMap: Map<string, RequestLogEntry>;
    showToast: (message: string, type?: ToastType, duration?: number) => HTMLElement;
    showNotification: (message: string) => void;
    showConfirmDialog: (title: string, message: string, options?: ConfirmDialogOptions) => Promise<boolean>;
    renderLogs: () => Promise<void>;
    handleExportLogs: () => Promise<void>;
    handleImportLogs: (e: Event) => Promise<void>;
    copyToClipboard: (text: string) => Promise<void>;
}

const MAX_LOG_IMPORT_BYTES = 10 * 1024 * 1024;

function safeStringify(value: unknown, space?: number): string {
    try {
        return JSON.stringify(value ?? null, null, space);
    } catch {
        return String(value ?? '');
    }
}

export function parseLocalDateBoundary(dateStr: string, endOfDay = false): number | undefined {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
    if (!match) return undefined;
    const year = Number(match[1]);
    const month = Number(match[2]) - 1;
    const day = Number(match[3]);
    const dt = endOfDay
        ? new Date(year, month, day, 23, 59, 59, 999)
        : new Date(year, month, day, 0, 0, 0, 0);
    return Number.isNaN(dt.getTime()) ? undefined : dt.getTime();
}

/**
 * Generates a shell-safe cURL command for a logged API request.
 */
export function generateCurlCommand(log: Partial<RequestLogEntry>): string {
    const esc = (s: unknown): string => String(s ?? '').replace(/'/g, "'\\''");
    let cmd = `curl -X POST '${esc(log.url)}'`;
    if (log.headers) {
        for (const [key, value] of Object.entries(log.headers)) {
            cmd += ` -H '${esc(key)}: ${esc(value)}'`;
        }
    }
    if (log.payload) {
        cmd += ` -d '${esc(JSON.stringify(log.payload))}'`;
    }
    return cmd;
}

export async function copyTextToClipboard(
    text: string,
    showToast: (message: string, type?: ToastType, duration?: number) => HTMLElement
): Promise<void> {
    try {
        await navigator.clipboard.writeText(text);
        showToast('Copied to clipboard!', 'success');
    } catch (err) {
        console.error('Failed to copy:', err);
        showToast('Failed to copy', 'error');
    }
}

export function bindLogPanelListeners(ctx: LogUiContext): void {
    let searchTimeout: ReturnType<typeof setTimeout> | undefined;

    document.getElementById('refresh-logs-btn')?.addEventListener('click', () => {
        void ctx.renderLogs();
    });

    document.getElementById('clear-logs-btn')?.addEventListener('click', async () => {
        const confirmed = await ctx.showConfirmDialog(
            'Clear All Logs',
            'Are you sure you want to clear ALL logs? This cannot be undone.',
            { confirmText: 'Clear Logs', danger: true }
        );
        if (confirmed) {
            await Logger.clear();
            await ctx.renderLogs();
            ctx.showToast('Logs cleared successfully', 'success');
        }
    });

    document.getElementById('export-logs-btn')?.addEventListener('click', () => {
        void ctx.handleExportLogs();
    });

    document.getElementById('import-logs-btn')?.addEventListener('click', () => {
        let input = document.getElementById('logs-file-input') as HTMLInputElement | null;
        if (!input) {
            input = document.createElement('input');
            input.id = 'logs-file-input';
            input.type = 'file';
            input.accept = '.json';
            input.style.display = 'none';
            document.body.appendChild(input);

            input.addEventListener('change', (e) => {
                void ctx.handleImportLogs(e);
            });
        }
        input.click();
    });

    const filterEvents = ['change', 'input'] as const;
    filterEvents.forEach((evt) => {
        document.getElementById('logs-filter-status')?.addEventListener(evt, () => {
            void ctx.renderLogs();
        });
        document.getElementById('logs-filter-date-start')?.addEventListener(evt, () => {
            void ctx.renderLogs();
        });
        document.getElementById('logs-filter-date-end')?.addEventListener(evt, () => {
            void ctx.renderLogs();
        });
        document.getElementById('logs-filter-search')?.addEventListener(evt, () => {
            if (searchTimeout) clearTimeout(searchTimeout);
            searchTimeout = setTimeout(() => {
                void ctx.renderLogs();
            }, 300);
        });
    });

    document.getElementById('config-log-auto-delete')?.addEventListener('change', (e) => {
        const val = parseInt((e.target as HTMLInputElement).value, 10);
        if (!Number.isNaN(val) && val >= 0) {
            Config.LOG_AUTO_DELETE_DAYS = val;
            saveConfig();
            if (val > 0) {
                void Logger.deleteOlderThan(val).then((count) => {
                    if (count > 0) ctx.showToast(`Pruned ${count} old logs`, 'info');
                });
            }
        }
    });
}

export function bindLogCopyDelegation(ctx: LogUiContext): void {
    document.getElementById('api-logs-container')?.addEventListener('click', async (e) => {
        const target = e.target as HTMLElement | null;
        if (!target) return;

        const curlBtn = target.closest('.copy-log-curl-btn');
        if (curlBtn) {
            e.stopPropagation();
            const logId = curlBtn.getAttribute('data-id');
            const log = logId ? ctx.renderedLogsMap.get(logId) : null;
            if (log) {
                await ctx.copyToClipboard(generateCurlCommand(log));
            }
            return;
        }

        const copyBtn = target.closest('.copy-log-resp-btn');
        if (copyBtn) {
            e.stopPropagation();
            e.preventDefault();
            const logId = copyBtn.getAttribute('data-id');
            const log = logId ? ctx.renderedLogsMap.get(logId) : null;
            if (log && log.response !== undefined && log.response !== null) {
                try {
                    const textToCopy =
                        typeof log.response === 'string' ? log.response : JSON.stringify(log.response, null, 2);
                    await navigator.clipboard.writeText(textToCopy);

                    const originalText = copyBtn.textContent;
                    copyBtn.textContent = '✅ Copied!';
                    copyBtn.classList.remove('bg-indigo-900/40', 'text-indigo-300');
                    copyBtn.classList.add('bg-green-900/40', 'text-green-400');

                    setTimeout(() => {
                        copyBtn.textContent = originalText;
                        copyBtn.classList.add('bg-indigo-900/40', 'text-indigo-300');
                        copyBtn.classList.remove('bg-green-900/40', 'text-green-400');
                    }, 2000);
                } catch (err) {
                    console.error('Failed to copy log:', err);
                    ctx.showToast('Failed to copy to clipboard', 'error');
                }
            }
        }
    });
}

export async function exportApiLogs(ctx: Pick<LogUiContext, 'showToast' | 'showNotification'>): Promise<void> {
    const btn = document.getElementById('export-logs-btn') as HTMLButtonElement | null;
    if (!btn) return;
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

        ctx.showToast(`Exported ${logs.length} logs`, 'success');
    } catch (error) {
        const err = error instanceof Error ? error : new Error(String(error));
        console.error('Export failed:', err);
        ctx.showNotification(`Export failed: ${err.message}`);
    } finally {
        btn.innerHTML = originalText;
        btn.disabled = false;
    }
}

export async function importApiLogs(
    e: Event,
    ctx: Pick<LogUiContext, 'showToast' | 'showNotification' | 'renderLogs'>
): Promise<void> {
    const input = e.target as HTMLInputElement | null;
    const file = input?.files?.[0];
    if (!file || !input) return;

    try {
        if (file.size > MAX_LOG_IMPORT_BYTES) {
            throw new Error('Log file exceeds the 10 MB import limit');
        }
        const text = await file.text();
        const logs: unknown = JSON.parse(text);

        if (!Array.isArray(logs)) throw new Error('Invalid log file format');

        const count = await Logger.import(logs as RequestLogEntry[]);
        ctx.showToast(`Imported ${count} logs successfully`, 'success');
        await ctx.renderLogs();
    } catch (error) {
        const err = error instanceof Error ? error : new Error(String(error));
        console.error('Import failed:', err);
        ctx.showNotification(`Import failed: ${err.message}`);
    }

    input.value = '';
}

export async function renderApiLogs(renderedLogsMap: Map<string, RequestLogEntry>): Promise<void> {
    const container = document.getElementById('api-logs-container');
    if (!container) return;

    const statusFilter =
        (document.getElementById('logs-filter-status') as HTMLSelectElement | null)?.value || 'all';
    const searchQuery =
        (document.getElementById('logs-filter-search') as HTMLInputElement | null)?.value.toLowerCase() || '';
    const dateStartStr = (document.getElementById('logs-filter-date-start') as HTMLInputElement | null)?.value;
    const dateEndStr = (document.getElementById('logs-filter-date-end') as HTMLInputElement | null)?.value;

    try {
        let logs: RequestLogEntry[];
        if (dateStartStr || dateEndStr) {
            const start = dateStartStr ? (parseLocalDateBoundary(dateStartStr, false) ?? 0) : 0;
            const end = dateEndStr
                ? (parseLocalDateBoundary(dateEndStr, true) ?? Date.now() + 86400000)
                : Date.now() + 86400000;
            logs = await Logger.query({ start, end, limit: 1000 });
        } else {
            logs = await Logger.getRecent(200);
        }

        const badge = document.getElementById('logs-count-badge');
        if (badge) {
            const count = logs.length;
            badge.textContent = count > 999 ? '999+' : String(count);
            if (count > 0) badge.classList.remove('hidden');
            else badge.classList.add('hidden');
        }

        const filtered = logs.filter((log) => {
            if (statusFilter !== 'all') {
                if (statusFilter === 'error' && log.status !== 'error') return false;
                if (statusFilter === 'success' && log.status !== 'success') return false;
            }
            if (searchQuery) {
                const searchStr = (
                    String(log.url || '') +
                    safeStringify(log.payload || '') +
                    safeStringify(log.response || '') +
                    String(log.error || '')
                ).toLowerCase();
                if (!searchStr.includes(searchQuery)) return false;
            }
            return true;
        });

        renderedLogsMap.clear();
        if (filtered.length === 0) {
            container.innerHTML = '<p class="text-sm text-gray-500 text-center py-8">No matching logs found.</p>';
            return;
        }

        container.innerHTML = filtered
            .map((log, index) => {
                const logKey = String(log.id ?? `log-${index}`);
                renderedLogsMap.set(logKey, log);

                const statusStr = String(log.status || 'unknown');
                const statusClass =
                    statusStr === 'success'
                        ? 'bg-green-900/40 text-green-400'
                        : statusStr === 'error'
                          ? 'bg-red-900/40 text-red-400'
                          : 'bg-yellow-900/40 text-yellow-400';
                const safeId = escapeHtml(logKey);
                const safeUrl = escapeHtml(String(log.url || ''));
                const safeTruncUrl = escapeHtml(truncate(String(log.url || ''), 50, 'start'));
                const safeHeaders = escapeHtml(safeStringify(log.headers ?? {}, 2));
                const safePayload = escapeHtml(safeStringify(log.payload ?? null, 2));
                const rawResponse =
                    typeof log.response === 'string' ? log.response : safeStringify(log.response ?? null, 2);
                const safeResponse = escapeHtml(rawResponse);
                const safeDuration = escapeHtml(String(log.duration ?? 0));

                return `
                <div class="log-entry bg-gray-900/50 rounded-lg border border-gray-700 overflow-hidden mb-4 last:mb-0">
                    <div class="flex items-center justify-between p-2 bg-gray-800/80 border-b border-gray-700">
                        <div class="flex items-center gap-2">
                            <span class="text-[10px] font-mono px-2 py-0.5 rounded ${statusClass}">
                                ${escapeHtml(statusStr.toUpperCase())}
                            </span>
                            <span class="text-[10px] text-gray-500 font-mono">${escapeHtml(String(log.timestamp || ''))}</span>
                            <span class="text-xs text-indigo-400 font-medium truncate max-w-[250px]" title="${safeUrl}">${safeTruncUrl}</span>
                        </div>
                        <div class="flex items-center gap-2">
                             <button type="button" class="copy-log-curl-btn text-[10px] bg-gray-700 hover:bg-gray-600 px-2 py-0.5 rounded transition-colors"
                                data-id="${safeId}">
                                Copy cURL
                            </button>
                            <span class="text-[10px] text-gray-500">${safeDuration}ms</span>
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
                                    <pre>${safeHeaders}</pre>
                                 </div>
                                 <div class="text-[10px] text-gray-400 font-mono">
                                    <div class="font-bold text-indigo-300 mb-1">Payload:</div>
                                    <pre class="bg-black/30 p-2 rounded max-h-40 overflow-auto custom-scrollbar whitespace-pre-wrap">${safePayload}</pre>
                                 </div>
                            </div>
                        </details>
                        <details class="group" open>
                            <summary class="text-xs text-gray-400 hover:text-gray-200 cursor-pointer select-none flex items-center justify-between gap-2">
                                <div class="flex items-center gap-2">
                                    <span class="transition-transform group-open:rotate-90">▶</span>
                                    📥 Raw Response
                                </div>
                                <button type="button" class="copy-log-resp-btn text-[10px] bg-indigo-900/40 hover:bg-indigo-800 text-indigo-300 px-2 py-0.5 rounded transition-colors flex items-center gap-1"
                                        data-id="${safeId}">
                                    📋 Copy Response
                                </button>
                            </summary>
                            <div class="mt-2 pl-4 border-l border-gray-700">
                                <pre class="text-[10px] font-mono bg-black/40 p-2 rounded max-h-80 overflow-auto custom-scrollbar ${statusStr === 'error' ? 'text-red-300' : 'text-green-300'} whitespace-pre-wrap">${safeResponse}</pre>
                            </div>
                        </details>
                        ${log.error ? `<div class="text-[10px] text-red-400 font-mono bg-red-900/20 p-2 rounded border border-red-800/50">⚠️ Error: ${escapeHtml(String(log.error))}</div>` : ''}
                    </div>
                </div>
            `;
            })
            .join('');
    } catch (e) {
        console.error('Failed to load selected logs:', e);
        container.innerHTML = '<p class="text-sm text-red-500 text-center py-8">Failed to load logs from storage.</p>';
    }
}
