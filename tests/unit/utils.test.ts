import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { truncate, escapeHtml, debounce, deepClone, sanitize } from '../../js/utils.js';

describe('utils', () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('truncates strings from end, middle, and start', () => {
        expect(truncate('short', 10)).toBe('short');
        expect(truncate('0123456789abcdef', 10, 'end')).toBe('0123456...');
        expect(truncate('0123456789abcdef', 10, 'start')).toBe('...9abcdef');
        expect(truncate('0123456789abcdef', 10, 'middle')).toBe('0123...def');
    });

    it('escapes HTML special characters safely', () => {
        expect(escapeHtml(`<img src="x" onerror='alert(1)'> &`)).toBe(
            '&lt;img src=&quot;x&quot; onerror=&#039;alert(1)&#039;&gt; &amp;'
        );
    });

    it('sanitizes strings in Node fallback without throwing', () => {
        expect(sanitize('<script>alert(1)</script>')).toBe('&lt;script&gt;alert(1)&lt;/script&gt;');
        expect(sanitize(42)).toBe('42');
    });

    it('debounces calls and supports flush() and cancel()', () => {
        const fn = vi.fn();
        const debounced = debounce(fn, 250);

        debounced('a');
        debounced('b');
        expect(fn).not.toHaveBeenCalled();

        debounced.flush();
        expect(fn).toHaveBeenCalledTimes(1);
        expect(fn).toHaveBeenCalledWith('b');

        debounced('c');
        debounced.cancel();
        vi.advanceTimersByTime(500);
        expect(fn).toHaveBeenCalledTimes(1);
    });

    it('deepClone creates an isolated copy', () => {
        const original = { a: 1, nested: { list: ['x', 'y'] } };
        const copy = deepClone(original);
        copy.nested.list.push('z');
        expect(original.nested.list).toEqual(['x', 'y']);
    });
});
