import { UI } from '../ui.js';

interface BeforeInstallPromptEvent extends Event {
    prompt: () => Promise<void>;
    userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

export const PWA = {
    deferredPrompt: null as BeforeInstallPromptEvent | null,

    init(): void {
        this._registerServiceWorker();
        this._setupOfflineIndicator();
        this._setupInstallPrompt();
    },

    _registerServiceWorker(): void {
        if ('serviceWorker' in navigator) {
            navigator.serviceWorker.register('sw.js')
                .then(reg => console.log('SW registered:', reg.scope))
                .catch(err => console.error('SW registration failed:', err));
        }
    },

    _setupOfflineIndicator(): void {
        const banner = document.getElementById('offline-indicator');
        if (!banner) return;

        const updateStatus = () => {
            if (navigator.onLine) {
                banner.classList.add('hidden');
            } else {
                banner.classList.remove('hidden');
            }
        };

        window.addEventListener('online', updateStatus);
        window.addEventListener('offline', updateStatus);
        updateStatus();
    },

    _setupInstallPrompt(): void {
        const installBtn = document.getElementById('pwa-install-btn');
        if (!installBtn) return;

        const isStandalone = window.matchMedia?.('(display-mode: standalone)').matches
            || (window.navigator as Navigator & { standalone?: boolean }).standalone === true;
        if (isStandalone) {
            installBtn.classList.add('hidden');
            return;
        }

        const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) && !(window as Window & { MSStream?: unknown }).MSStream;
        if (isIOS) {
            installBtn.classList.remove('hidden');
        }

        window.addEventListener('beforeinstallprompt', (e) => {
            e.preventDefault();
            this.deferredPrompt = e as BeforeInstallPromptEvent;
            installBtn.classList.remove('hidden');
        });

        window.addEventListener('appinstalled', () => {
            this.deferredPrompt = null;
            installBtn.classList.add('hidden');
            UI.showToast('App installed successfully', 'success');
        });

        installBtn.addEventListener('click', async () => {
            if (this.deferredPrompt) {
                await this.deferredPrompt.prompt();
                await this.deferredPrompt.userChoice;
                this.deferredPrompt = null;
                installBtn.classList.add('hidden');
            } else if (isIOS) {
                UI.showNotification(
                    'To install on iOS Safari:\n1. Tap the Share button at the bottom of Safari.\n2. Select "Add to Home Screen".\n3. Tap "Add" to launch in full-screen standalone mode.'
                );
            }
        });
    }
};
