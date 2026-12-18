import DOMPurify from 'dompurify';
import JSZip from 'jszip';
import { App } from './app.js';
import { State } from './state.js';
import { UI } from './ui.js';
import { Api } from './api.js';
import {
    loadConfig,
    saveConfig,
    Config,
    isUsingDefault,
    resetToDefault,
    updateConfigValue,
    arrayBufferToBase64,
    exportConfigForDebug
} from './config.js';
import { DragDrop } from './modules/drag-drop.js';
import { ImportExport } from './modules/import-export.js';
import { Settings } from './modules/settings.js';
import { Mindmap } from './modules/mindmap.js';
import { Logger } from './logger.js';
import { PWA } from './modules/pwa.js';

// Keep DOMPurify & JSZip available on window for compatibility with existing test mocks
if (typeof window !== 'undefined') {
    window.DOMPurify = window.DOMPurify || DOMPurify;
    window.JSZip = window.JSZip || (JSZip as unknown as typeof window.JSZip);
}

document.addEventListener('DOMContentLoaded', async () => {
    await loadConfig();
    await App.init();
    PWA.init();

    // Expose modules on localhost for Playwright E2E test fixtures
    if (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1') {
        window.App = App;
        window.State = State;
        window.UI = UI;
        window.Api = Api;
        window.Config = Config;
        window.loadConfig = loadConfig;
        window.saveConfig = saveConfig;
        window.isUsingDefault = isUsingDefault;
        window.resetToDefault = resetToDefault;
        window.updateConfigValue = updateConfigValue;
        window.arrayBufferToBase64 = arrayBufferToBase64;
        window.exportConfigForDebug = exportConfigForDebug;
        window.DragDrop = DragDrop;
        window.ImportExport = ImportExport;
        window.Settings = Settings;
        window.Mindmap = Mindmap;
        window.Logger = Logger;
    }
});
