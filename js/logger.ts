import { Config } from './config.js';
import { redactHeaders } from './api/providers.js';

const DB_NAME = 'wildcards_db';
const STORE_NAME = 'api_logs';
const DB_VERSION = 2;

export interface LogEntry {
    id: string;
    createdAt?: number;
    timestamp: string;
    url: string;
    payload?: unknown;
    headers?: Record<string, string>;
    status: string;
    response?: unknown;
    error?: string | null;
    duration?: number;
    startTime: number;
}

export type RequestLogEntry = LogEntry;

export interface LogQueryOptions {
    start?: number;
    end?: number;
    limit?: number;
}

/**
 * IndexedDB Wrapper for API Logging
 */
export const Logger = {
    db: null as IDBDatabase | null,
    _initPromise: null as Promise<void> | null,
    _pruning: false,

    async init(): Promise<void> {
        if (this.db) return;
        if (this._initPromise) return this._initPromise;

        this._initPromise = new Promise<void>((resolve, reject) => {
            const request = indexedDB.open(DB_NAME, DB_VERSION);

            request.onerror = (event) => {
                const target = event.target as IDBOpenDBRequest;
                console.error('Logger: Database error', target.error);
                this._initPromise = null;
                reject(target.error);
            };

            request.onsuccess = (event) => {
                this.db = (event.target as IDBOpenDBRequest).result;
                resolve();
                void this._pruneLogs();
            };

            request.onupgradeneeded = (event) => {
                const req = event.target as IDBOpenDBRequest;
                const db = req.result;
                if (!db.objectStoreNames.contains(STORE_NAME)) {
                    const objectStore = db.createObjectStore(STORE_NAME, { keyPath: 'id' });
                    objectStore.createIndex('timestamp', 'timestamp', { unique: false });
                    objectStore.createIndex('startTime', 'startTime', { unique: false });
                    objectStore.createIndex('created_at', 'createdAt', { unique: false });
                } else {
                    const store = req.transaction?.objectStore(STORE_NAME);
                    if (store && !store.indexNames.contains('created_at')) {
                        store.createIndex('created_at', 'createdAt', { unique: false });
                    }
                }
            };
        });

        return this._initPromise;
    },

    async logRequest(entry: LogEntry): Promise<void> {
        if (!this.db) await this.init();
        const db = this.db!;

        return new Promise((resolve, reject) => {
            const transaction = db.transaction([STORE_NAME], 'readwrite');
            const store = transaction.objectStore(STORE_NAME);
            const request = store.add(entry);

            request.onsuccess = () => {
                if (Math.random() < 0.1) void this._pruneLogs();
                resolve();
            };
            request.onerror = (e) => reject((e.target as IDBRequest).error);
        });
    },

    async logResponse(id: string, response: unknown, error: string | null = null): Promise<LogEntry | null> {
        if (!this.db) await this.init();
        const db = this.db!;

        return new Promise((resolve, reject) => {
            const transaction = db.transaction([STORE_NAME], 'readwrite');
            const store = transaction.objectStore(STORE_NAME);
            const getReq = store.get(id);

            getReq.onsuccess = () => {
                const entry = getReq.result as LogEntry | undefined;
                if (entry) {
                    entry.duration = Math.round(performance.now() - entry.startTime);
                    entry.status = error ? 'error' : 'success';
                    entry.response = response;
                    entry.error = error;

                    const putReq = store.put(entry);
                    putReq.onsuccess = () => resolve(entry);
                    putReq.onerror = (e) => reject((e.target as IDBRequest).error);
                } else {
                    resolve(null);
                }
            };

            getReq.onerror = (e) => reject((e.target as IDBRequest).error);
        });
    },

    async getRecent(limit = 100): Promise<LogEntry[]> {
        if (!this.db) await this.init();
        const db = this.db!;

        return new Promise((resolve, reject) => {
            const transaction = db.transaction([STORE_NAME], 'readonly');
            const store = transaction.objectStore(STORE_NAME);
            const indexName = store.indexNames.contains('created_at') ? 'created_at' : 'startTime';
            const index = store.index(indexName);

            const request = index.openCursor(null, 'prev');
            const results: LogEntry[] = [];

            request.onsuccess = (event) => {
                const cursor = (event.target as IDBRequest<IDBCursorWithValue | null>).result;
                if (cursor && results.length < limit) {
                    results.push(cursor.value as LogEntry);
                    cursor.continue();
                } else {
                    resolve(results);
                }
            };

            request.onerror = (e) => reject((e.target as IDBRequest).error);
        });
    },

    async query({ start, end, limit = 1000 }: LogQueryOptions = {}): Promise<LogEntry[]> {
        if (!this.db) await this.init();
        const db = this.db!;

        return new Promise((resolve, reject) => {
            const transaction = db.transaction([STORE_NAME], 'readonly');
            const store = transaction.objectStore(STORE_NAME);
            const index = store.indexNames.contains('created_at') ? store.index('created_at') : store.index('startTime');

            let range: IDBKeyRange | null = null;
            if (start !== undefined || end !== undefined) {
                range = IDBKeyRange.bound(start ?? 0, end ?? Date.now() + 86400000);
            }

            const request = index.openCursor(range, 'prev');
            const results: LogEntry[] = [];

            request.onsuccess = (event) => {
                const cursor = (event.target as IDBRequest<IDBCursorWithValue | null>).result;
                if (cursor && results.length < limit) {
                    results.push(cursor.value as LogEntry);
                    cursor.continue();
                } else {
                    resolve(results);
                }
            };
            request.onerror = (e) => reject((e.target as IDBRequest).error);
        });
    },

    async getAll(): Promise<LogEntry[]> {
        if (!this.db) await this.init();
        const db = this.db!;

        return new Promise((resolve, reject) => {
            const transaction = db.transaction([STORE_NAME], 'readonly');
            const store = transaction.objectStore(STORE_NAME);
            const request = store.getAll();

            request.onsuccess = () => resolve(request.result as LogEntry[]);
            request.onerror = (e) => reject((e.target as IDBRequest).error);
        });
    },

    async clear(): Promise<void> {
        if (!this.db) await this.init();
        const db = this.db!;

        return new Promise((resolve, reject) => {
            const transaction = db.transaction([STORE_NAME], 'readwrite');
            const store = transaction.objectStore(STORE_NAME);
            const request = store.clear();

            request.onsuccess = () => resolve();
            request.onerror = (e) => reject((e.target as IDBRequest).error);
        });
    },

    async import(entries: LogEntry[]): Promise<number> {
        if (!entries || !Array.isArray(entries)) throw new Error('Invalid log data');
        if (!this.db) await this.init();
        const db = this.db!;
        const maxEntries = Config.LOG_MAX_ENTRIES || 5000;
        const boundedEntries = entries.slice(-maxEntries);

        return new Promise((resolve, reject) => {
            const transaction = db.transaction([STORE_NAME], 'readwrite');
            const store = transaction.objectStore(STORE_NAME);
            let processed = 0;

            transaction.oncomplete = () => {
                void this._pruneLogs();
                resolve(processed);
            };
            transaction.onerror = (e) => reject((e.target as IDBTransaction).error);

            boundedEntries.forEach(entry => {
                if (
                    entry &&
                    typeof entry === 'object' &&
                    typeof entry.id === 'string' &&
                    typeof entry.url === 'string' &&
                    typeof entry.timestamp === 'string'
                ) {
                    const sanitizedEntry: LogEntry = {
                        ...entry,
                        url: entry.url.replace(/([?&])key=[^&]+/gi, '$1key=****'),
                        headers: entry.headers && typeof entry.headers === 'object'
                            ? redactHeaders(entry.headers)
                            : {},
                        createdAt: typeof entry.createdAt === 'number' ? entry.createdAt : Date.now(),
                        startTime: typeof entry.startTime === 'number' ? entry.startTime : 0,
                        status: typeof entry.status === 'string' ? entry.status : 'unknown'
                    };
                    store.put(sanitizedEntry);
                    processed++;
                }
            });
        });
    },

    async deleteOlderThan(days: number): Promise<number> {
        if (!days || days <= 0) return 0;
        if (!this.db) await this.init();
        const db = this.db!;

        return new Promise((resolve, reject) => {
            const cutoffTime = Date.now() - (days * 24 * 60 * 60 * 1000);
            const transaction = db.transaction([STORE_NAME], 'readwrite');
            const store = transaction.objectStore(STORE_NAME);

            if (store.indexNames.contains('created_at')) {
                const index = store.index('created_at');
                const range = IDBKeyRange.upperBound(cutoffTime);
                const request = index.openCursor(range);
                let deleted = 0;

                request.onsuccess = (event) => {
                    const cursor = (event.target as IDBRequest<IDBCursorWithValue | null>).result;
                    if (cursor) {
                        cursor.delete();
                        deleted++;
                        cursor.continue();
                    }
                };

                transaction.oncomplete = () => resolve(deleted);
                transaction.onerror = (e) => reject((e.target as IDBTransaction).error);
            } else {
                resolve(0);
            }
        });
    },

    async _pruneLogs(): Promise<void> {
        if (!this.db || this._pruning) return;
        this._pruning = true;
        try {
            const maxEntries = Config.LOG_MAX_ENTRIES || 5000;
            const count = await this._count();
            if (count <= maxEntries) return;

            const toDelete = count - maxEntries;
            await new Promise<void>((resolve) => {
                const transaction = this.db!.transaction([STORE_NAME], 'readwrite');
                const store = transaction.objectStore(STORE_NAME);
                const index = store.indexNames.contains('created_at') ? store.index('created_at') : store.index('startTime');

                const request = index.openCursor();
                let deleted = 0;

                request.onsuccess = (event) => {
                    const cursor = (event.target as IDBRequest<IDBCursorWithValue | null>).result;
                    if (cursor && deleted < toDelete) {
                        cursor.delete();
                        deleted++;
                        cursor.continue();
                    }
                };
                transaction.oncomplete = () => resolve();
                transaction.onerror = () => resolve();
            });
        } finally {
            this._pruning = false;
        }
    },

    async _count(): Promise<number> {
        if (!this.db) return 0;
        const db = this.db;
        return new Promise((resolve) => {
            const transaction = db.transaction([STORE_NAME], 'readonly');
            const store = transaction.objectStore(STORE_NAME);
            const req = store.count();
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => resolve(0);
        });
    }
};
