/**
 * Drag and Drop Module
 * Handles all drag-and-drop functionality for reordering categories and wildcards.
 */

// TODO: Add touch support using Touch Events API or a library like SortableJS
// TODO: Implement drag preview customization (ghost image)
// TODO: Add haptic feedback on mobile devices when dragging
// TODO: Support multi-select drag (drag multiple selected items at once)

import { State } from '../state.js';
import { UI } from '../ui.js';

const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export const DragDrop = {
    /**
     * Reference to the currently active drop target element.
     * Used for performance optimization to avoid DOM querying during dragover.
     * @type {HTMLElement|null}
     */
    activeDropTarget: null,

    /**
     * Reference to the currently dragged item's path.
     * Managed by the App module.
     */
    draggedPath: null,

    /**
     * Sets the dragged path reference.
     * @param {string|null} path 
     */
    setDraggedPath(path) {
        this.draggedPath = path;
    },

    /**
     * Gets the current dragged path.
     * @returns {string|null}
     */
    getDraggedPath() {
        return this.draggedPath;
    },

    /**
     * Handles the dragstart event.
     * @param {DragEvent} e 
     */
    handleDragStart(e) {
        const target = /** @type {HTMLElement} */ (e.target).closest('[data-path]');
        if (target && target.dataset.path && e.dataTransfer) {
            this.draggedPath = target.dataset.path;
            e.dataTransfer.setData('text/plain', this.draggedPath);
            e.dataTransfer.effectAllowed = 'move';
            requestAnimationFrame(() => target.classList.add('dragging'));
            document.body.classList.add('dragging-active');
        }
    },

    /**
     * Handles the dragover event - manages visual drop indicators.
     * @param {DragEvent} e 
     */
    handleDragOver(e) {
        e.preventDefault();
        const target = /** @type {HTMLElement} */ (e.target).closest('[data-path]');
        if (!target || target.dataset.path === this.draggedPath) return;

        // Clean up any existing classes on previously active target
        if (this.activeDropTarget && this.activeDropTarget !== target) {
            this.activeDropTarget.classList.remove('drop-target-active', 'drop-line-before', 'drop-line-after', 'drop-inside');
        }
        this.activeDropTarget = target;

        const rect = target.getBoundingClientRect();
        const relY = e.clientY - rect.top;
        const height = rect.height;

        target.classList.add('drop-target-active');

        // Remove all position classes first
        target.classList.remove('drop-line-before', 'drop-line-after', 'drop-inside');

        // Check for separator
        if (target.classList.contains('dnd-separator')) {
            target.classList.add('drop-inside');
            return;
        }

        // If it's a category (details), allow dropping inside
        const isCategory = target.tagName === 'DETAILS';

        if (isCategory && relY > height * 0.25 && relY < height * 0.75) {
            target.classList.add('drop-inside');
        } else if (relY < height / 2) {
            target.classList.add('drop-line-before');
        } else {
            target.classList.add('drop-line-after');
        }
    },

    /**
     * Handles the dragleave event - cleans up visual indicators.
     * @param {DragEvent} e 
     */
    handleDragLeave(e) {
        const target = /** @type {HTMLElement} */ (e.target).closest('[data-path]');
        if (target && (!e.relatedTarget || !target.contains(/** @type {Node} */ (e.relatedTarget)))) {
            target.classList.remove('drop-target-active', 'drop-line-before', 'drop-line-after', 'drop-inside');
            if (target === this.activeDropTarget) {
                this.activeDropTarget = null;
            }
        }
    },

    /**
     * Handles the drop event - executes the move operation.
     * @param {DragEvent} e 
     */
    handleDrop(e) {
        e.preventDefault();
        const target = /** @type {HTMLElement} */ (e.target).closest('[data-path]');

        // Capture draggedPath before cleanup
        const srcPath = this.draggedPath || e.dataTransfer?.getData('text/plain') || null;
        this.handleDragEnd(e); // Clean visuals immediately

        if (!target || !srcPath) return;

        const destPath = target.dataset.path;

        if (!destPath || srcPath === destPath) return;

        // Determine position based on cursor location
        const rect = target.getBoundingClientRect();
        const relY = e.clientY - rect.top;
        const height = rect.height;
        let position = 'after';
        const isCategory = target.tagName === 'DETAILS';
        const isSeparator = target.classList.contains('dnd-separator');

        if (isSeparator) {
            position = 'inside';
        } else if (isCategory && relY > height * 0.25 && relY < height * 0.75) {
            position = 'inside';
        } else if (relY < height / 2) {
            position = 'before';
        }

        // Execute Move (saves history only after validation succeeds)
        this.moveItem(srcPath, destPath, position);
    },

    /**
     * Moves an item from source path to destination path.
     * @param {string} srcPath - Source item path
     * @param {string} destPath - Destination item path
     * @param {string} position - 'before', 'after', or 'inside'
     */
    moveItem(srcPath, destPath, position) {
        if (!srcPath || !destPath || srcPath === destPath) return;

        // Validation: Cannot move parent inside itself or a child
        if (destPath.startsWith(srcPath + '/')) {
            UI.showToast("Cannot move parent inside child", 'error');
            return;
        }

        // 1. Get Source Data
        const srcParent = State.getParentObjectByPath(srcPath);
        const srcKey = srcPath.split('/').pop();
        if (!srcParent || !srcKey || UNSAFE_KEYS.has(srcKey)) return;
        if (!Object.prototype.hasOwnProperty.call(srcParent, srcKey)) return;
        const srcData = srcParent[srcKey];

        // 2. Identify Dest Parent and Key
        const destParent = position === 'inside'
            ? State.getObjectByPath(destPath)
            : State.getParentObjectByPath(destPath);
        if (!destParent || typeof destParent !== 'object') return;

        if (position === 'inside' && Array.isArray(destParent.wildcards)) {
            UI.showToast("Cannot drop inside a wildcard list", 'error');
            return;
        }

        // 3. Compare parent paths instead of Proxy references (proxies are recreated per lookup)
        const srcParentPath = srcPath.substring(0, srcPath.lastIndexOf('/'));
        const destParentPath = position === 'inside'
            ? destPath
            : destPath.substring(0, destPath.lastIndexOf('/'));

        // Skip no-op moves within the same parent (tree keys are rendered alphabetically)
        if (srcParentPath === destParentPath) {
            return;
        }

        // Block overwriting an existing sibling in a different parent
        if (Object.prototype.hasOwnProperty.call(destParent, srcKey)) {
            UI.showToast("Item with this name already exists in destination", 'error');
            return;
        }

        // 4. Snapshot undo state only once the move is validated
        State.saveStateToHistory();

        // 5. Remove from Source and Insert into Destination
        delete srcParent[srcKey];
        destParent[srcKey] = srcData;

        // TODO: Implement custom ordering (allow manual sort order, not just alphabetical)
        // TODO: Add animation when items are reordered (FLIP technique)
        // Note: Current architecture uses alphabetically sorted Object keys.
        // 'before'/'after' positions work for selecting the target parent,
        // but final order is determined by alphabetical sorting in render.
    },

    /**
     * Handles the dragend event - final cleanup.
     * @param {DragEvent} e 
     */
    handleDragEnd(_e) {
        this.draggedPath = null;
        this.activeDropTarget = null;
        document.body.classList.remove('dragging-active');
        document.querySelectorAll('.dragging, .drop-target-active, .drop-line-before, .drop-line-after, .drop-inside')
            .forEach(el => el.classList.remove('dragging', 'drop-target-active', 'drop-line-before', 'drop-line-after', 'drop-inside'));
    },

    /**
     * Binds drag-and-drop event listeners to a container element.
     * @param {HTMLElement} container 
     * @param {AddEventListenerOptions} [options]
     */
    bindEvents(container, options) {
        container.addEventListener('dragstart', (e) => this.handleDragStart(e), options);
        container.addEventListener('dragover', (e) => this.handleDragOver(e), options);
        container.addEventListener('dragleave', (e) => this.handleDragLeave(e), options);
        container.addEventListener('drop', (e) => this.handleDrop(e), options);
        container.addEventListener('dragend', (e) => this.handleDragEnd(e), options);
    }
};
