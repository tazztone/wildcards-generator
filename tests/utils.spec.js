// @ts-check
const { test, expect } = require('@playwright/test');

test.describe('Utils Unit Tests', () => {

    test.beforeEach(async ({ page }) => {
        await page.goto('/');
        await page.waitForLoadState('networkidle');
    });

    test('truncate limits string length and adds ellipsis', async ({ page }) => {
        const result = await page.evaluate(async () => {
            const { truncate } = await import('./js/utils.js');
            return {
                short: truncate('hello', 10),
                exact: truncate('hello world', 11),
                longEnd: truncate('hello world', 8),
                longStart: truncate('hello world', 8, 'start'),
                longMiddle: truncate('hello world', 8, 'middle'),
                tooShortForEllipsis: truncate('hello world', 2),
                notString: truncate(null, 5),
                middleEdge: truncate('hello', 4, 'middle')
            };
        });

        expect(result.short).toBe('hello');
        expect(result.exact).toBe('hello world');
        expect(result.longEnd).toBe('hello...');
        expect(result.longStart).toBe('...world');
        expect(result.longMiddle).toBe('hel...ld');
        expect(result.tooShortForEllipsis).toBe('he');
        expect(result.notString).toBe('');
        expect(result.middleEdge).toBe('h...');
    });

    test('deepClone creates an independent copy', async ({ page }) => {
        const result = await page.evaluate(async () => {
            const { deepClone } = await import('./js/utils.js');
            const original = { a: 1, b: { c: 2 } };
            const clone = deepClone(original);

            // Modify clone
            clone.b.c = 3;

            return { original, clone };
        });

        expect(result.original.b.c).toBe(2);
        expect(result.clone.b.c).toBe(3);
        expect(result.clone).toEqual({ a: 1, b: { c: 3 } });
    });

    test('deepClone handles primitive values correctly', async ({ page }) => {
        const result = await page.evaluate(async () => {
            const { deepClone } = await import('./js/utils.js');
            return {
                stringClone: deepClone('test'),
                numberClone: deepClone(42),
                booleanClone: deepClone(true),
                nullClone: deepClone(null),
                undefinedClone: deepClone(undefined)
            };
        });

        expect(result.stringClone).toBe('test');
        expect(result.numberClone).toBe(42);
        expect(result.booleanClone).toBe(true);
        expect(result.nullClone).toBe(null);
        expect(result.undefinedClone).toBe(undefined);
    });

    test('deepClone handles arrays and nested arrays', async ({ page }) => {
        const result = await page.evaluate(async () => {
            const { deepClone } = await import('./js/utils.js');
            const original = [1, [2, 3], { a: 4 }];
            const clone = deepClone(original);

            // Modify clone
            clone[1][0] = 99;
            clone[2].a = 100;

            return { original, clone };
        });

        expect(result.original).toEqual([1, [2, 3], { a: 4 }]);
        expect(result.clone).toEqual([1, [99, 3], { a: 100 }]);
    });

    test('escapeHtml correctly escapes special characters', async ({ page }) => {
        const result = await page.evaluate(async () => {
            const { escapeHtml } = await import('./js/utils.js');
            return {
                ampersand: escapeHtml('a & b'),
                lessThan: escapeHtml('a < b'),
                greaterThan: escapeHtml('a > b'),
                doubleQuotes: escapeHtml('a "b" c'),
                singleQuotes: escapeHtml("a 'b' c"),
                allMixed: escapeHtml('<script>alert("xss & \'evil\'")</script>'),
                nullValue: escapeHtml(null),
                undefinedValue: escapeHtml(undefined),
                numberValue: escapeHtml(123),
                booleanValue: escapeHtml(true)
            };
        });

        expect(result.ampersand).toBe('a &amp; b');
        expect(result.lessThan).toBe('a &lt; b');
        expect(result.greaterThan).toBe('a &gt; b');
        expect(result.doubleQuotes).toBe('a &quot;b&quot; c');
        expect(result.singleQuotes).toBe('a &#039;b&#039; c');
        expect(result.allMixed).toBe('&lt;script&gt;alert(&quot;xss &amp; &#039;evil&#039;&quot;)&lt;/script&gt;');
        expect(result.nullValue).toBe('');
        expect(result.undefinedValue).toBe('');
        expect(result.numberValue).toBe('123');
        expect(result.booleanValue).toBe('true');
    });

    test('sanitize function escapes HTML', async ({ page }) => {
        const result = await page.evaluate(async () => {
            // Import utils dynamically
            const { sanitize } = await import('./js/utils.js');
            return sanitize('<script>alert("xss")</script>');
        });

        expect(result).toBe('');
    });

    test('debounce function delays execution', async ({ page }) => {
        const result = await page.evaluate(async () => {
             const { debounce } = await import('./js/utils.js');
             let counter = 0;
             const inc = debounce(() => counter++, 50);

             inc();
             inc();
             inc();

             // Wait less than delay
             await new Promise(r => setTimeout(r, 10));
             const check1 = counter;

             // Wait more than delay
             await new Promise(r => setTimeout(r, 60));
             const check2 = counter;

             return { check1, check2 };
        });

        expect(result.check1).toBe(0);
        expect(result.check2).toBe(1);
    });
});
