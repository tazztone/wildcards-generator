import { Api } from '../api.js';
import { UI } from '../ui.js';
import { State } from '../state.js';

export const Settings = {
    async verifyStoredApiKeys(): Promise<void> {
        const lastVerify = localStorage.getItem('wildcards_last_api_verify');
        const now = Date.now();
        const skipNetwork = Boolean(lastVerify && (now - parseInt(lastVerify, 10)) < 86400000);

        const panels = document.querySelectorAll('.api-settings-panel');
        let anyVerified = false;

        for (const panel of panels) {
            const provider = panel.id.replace('settings-', '');

            const input = panel.querySelector<HTMLInputElement>('.api-key-input');
            if (!input) continue;
            const key = input.value.trim();
            if (!key) continue;

            const btn = panel.querySelector<HTMLButtonElement>('.test-conn-btn');
            if (!btn) continue;

            btn.disabled = true;
            btn.textContent = '⏳ ...';

            try {
                if (skipNetwork) {
                    UI.populateModelList(provider, State?.state?.availableModels || []);

                    btn.textContent = '✓ Verified';
                    btn.classList.remove('bg-indigo-600', 'hover:bg-indigo-700');
                    btn.classList.add('bg-green-600', 'hover:bg-green-700');

                    setTimeout(() => {
                        btn.textContent = '🔌 Test';
                        btn.disabled = false;
                        btn.classList.add('bg-indigo-600', 'hover:bg-indigo-700');
                        btn.classList.remove('bg-green-600', 'hover:bg-green-700');
                    }, 2000);

                    this._setupKeyResetListener(input, btn);
                } else {
                    const models = await Api.testConnection(provider, null, key);
                    UI.populateModelList(provider, models);
                    anyVerified = true;

                    btn.textContent = '✓ Verified';
                    btn.classList.remove('bg-indigo-600', 'hover:bg-indigo-700');
                    btn.classList.add('bg-green-600', 'hover:bg-green-700');

                    setTimeout(() => {
                        btn.textContent = '🔌 Test';
                        btn.disabled = false;
                        btn.classList.add('bg-indigo-600', 'hover:bg-indigo-700');
                        btn.classList.remove('bg-green-600', 'hover:bg-green-700');
                    }, 2000);

                    this._setupKeyResetListener(input, btn);
                }
            } catch (e) {
                console.warn(`Auto-verify failed for ${provider}:`, e);
                btn.textContent = '⚠️ Invalid';
                btn.className = 'test-conn-btn bg-red-600 hover:bg-red-700 text-white font-medium py-2 px-4 rounded-md transition-colors shadow-sm whitespace-nowrap';
                btn.disabled = false;
                this._setupKeyResetListener(input, btn);
            }
        }

        if (anyVerified && !skipNetwork) {
            localStorage.setItem('wildcards_last_api_verify', now.toString());
        }
    },

    _setupKeyResetListener(input: HTMLInputElement, btn: HTMLButtonElement): void {
        input.addEventListener('input', () => {
            if (btn.textContent === '⚠️ Invalid') {
                btn.textContent = '🔌 Test';
                btn.className = 'test-conn-btn bg-indigo-600 hover:bg-indigo-700 text-white font-medium py-2 px-4 rounded-md transition-colors shadow-sm whitespace-nowrap';
            }
        }, { once: true });
    }
};
