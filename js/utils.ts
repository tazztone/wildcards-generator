import DOMPurify from 'dompurify';

export const truncate = (
    str: unknown,
    maxLength: number,
    position: 'start' | 'middle' | 'end' = 'end'
): string => {
    if (typeof str !== 'string' || str.length <= maxLength) return typeof str === 'string' ? str : '';
    const ellipsis = '...';
    if (maxLength <= ellipsis.length) return str.slice(0, maxLength);
    const chars = maxLength - ellipsis.length;
    if (position === 'start') return ellipsis + str.slice(-chars);
    if (position === 'middle') {
        const rightChars = Math.floor(chars / 2);
        return str.slice(0, Math.ceil(chars / 2)) + ellipsis + (rightChars > 0 ? str.slice(-rightChars) : '');
    }
    return str.slice(0, chars) + ellipsis;
};

export const deepClone = <T>(obj: T): T => {
    if (obj === undefined) return undefined as T;
    return structuredClone(obj);
};

export const escapeHtml = (unsafe: unknown): string => {
    return String(unsafe || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
};

export const sanitize = (input: unknown): string => {
    const str = typeof input === 'string' ? input : String(input ?? '');
    if (typeof window !== 'undefined') {
        const purifier = window.DOMPurify || DOMPurify;
        if (purifier && typeof purifier.sanitize === 'function') {
            return purifier.sanitize(str);
        }
    }
    return str
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
};

export interface DebouncedFunction<T extends (...args: any[]) => any> {
    (...args: Parameters<T>): void;
    flush: () => void;
    cancel: () => void;
}

export const debounce = <T extends (...args: any[]) => any>(
    func: T,
    wait: number
): DebouncedFunction<T> => {
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let latestArgs: Parameters<T> | null = null;
    let context: unknown = null;

    const debounced = function (this: unknown, ...args: Parameters<T>) {
        latestArgs = args;
        // eslint-disable-next-line @typescript-eslint/no-this-alias
        context = this;
        if (timeout !== undefined) clearTimeout(timeout);
        timeout = setTimeout(() => {
            timeout = undefined;
            if (latestArgs) {
                const argsToCall = latestArgs;
                const ctxToCall = context;
                latestArgs = null;
                context = null;
                func.apply(ctxToCall, argsToCall);
            }
        }, wait);
    } as DebouncedFunction<T>;

    debounced.flush = function () {
        if (timeout !== undefined) {
            clearTimeout(timeout);
            timeout = undefined;
        }
        if (latestArgs) {
            const argsToCall = latestArgs;
            const ctxToCall = context;
            latestArgs = null;
            context = null;
            func.apply(ctxToCall, argsToCall);
        }
    };

    debounced.cancel = function () {
        if (timeout !== undefined) {
            clearTimeout(timeout);
            timeout = undefined;
        }
        latestArgs = null;
        context = null;
    };

    return debounced;
};
