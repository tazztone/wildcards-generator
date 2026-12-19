import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { showNotificationDialog } from '../../js/ui/dialogs.js';

describe('audit safeguards', () => {
    it('index.html contains zero inline event handlers for strict script-src self CSP', () => {
        const html = fs.readFileSync(path.resolve(process.cwd(), 'index.html'), 'utf8');
        const inlineHandlers = html.match(/\son[a-z]+\s*=/gi) || [];
        expect(inlineHandlers).toEqual([]);
    });

    it('showNotificationDialog does not throw when invoked before UI.init() populates dialog elements', () => {
        expect(() => {
            showNotificationDialog(
                {
                    dialog: null as any,
                    dialogMessage: null as any,
                    dialogConfirmButtons: null as any,
                    dialogConfirm: null as any,
                    dialogCancel: null as any,
                    dialogClose: null as any
                },
                'Corrupted configuration detected.'
            );
        }).not.toThrow();
    });
});
