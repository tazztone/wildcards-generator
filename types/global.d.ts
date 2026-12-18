import type DOMPurify from 'dompurify';
import type JSZip from 'jszip';

declare global {
    interface Window {
        DOMPurify?: typeof DOMPurify;
        JSZip?: typeof JSZip;
        App?: any;
        State?: any;
        UI?: any;
        Api?: any;
        Config?: any;
        loadConfig?: any;
        saveConfig?: any;
        isUsingDefault?: any;
        resetToDefault?: any;
        updateConfigValue?: any;
        arrayBufferToBase64?: any;
        exportConfigForDebug?: any;
        DragDrop?: any;
        ImportExport?: any;
        Settings?: any;
        Mindmap?: any;
        Logger?: any;
    }
}

export {};
