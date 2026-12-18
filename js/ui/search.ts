import { State } from '../state.js';
import { escapeHtml } from '../utils.js';

export interface SearchUiContext {
    container: HTMLElement;
    breadcrumbs: HTMLElement | null;
    searchResultsCount: HTMLElement | null;
    hydrateCategory: (el: HTMLDetailsElement) => void;
    clearSearchHighlights: () => void;
    applySearchHighlights: (query: string) => void;
    renderBreadcrumbs: (path: string) => void;
}

/**
 * Pure in-memory check whether any category name or wildcard inside a data subtree matches the normalized query.
 * Avoids hydrating collapsed DOM subtrees that have zero matches during search.
 */
export function subtreeMatchesQuery(data: unknown, normalizedQuery: string): boolean {
    if (!normalizedQuery) return true;
    if (!data || typeof data !== 'object') return false;

    const record = data as Record<string, unknown>;
    if (Array.isArray(record.wildcards)) {
        return record.wildcards.some((w) => String(w).toLowerCase().includes(normalizedQuery));
    }

    for (const [key, value] of Object.entries(record)) {
        if (key === 'instruction' || key === '_id') continue;
        if (key.replace(/_/g, ' ').toLowerCase().includes(normalizedQuery)) return true;
        if (key.toLowerCase().includes(normalizedQuery)) return true;
        if (subtreeMatchesQuery(value, normalizedQuery)) return true;
    }

    return false;
}

/**
 * Removes all <mark class="search-highlight"> elements from the DOM.
 */
export function clearSearchHighlights(): void {
    document.querySelectorAll('mark.search-highlight').forEach((mark) => {
        const parent = mark.parentNode;
        if (parent) {
            parent.replaceChild(document.createTextNode(mark.textContent || ''), mark);
            parent.normalize();
        }
    });
}

/**
 * Wraps matching text inside a single DOM element with <mark class="search-highlight">.
 */
export function highlightTextInElement(el: Element, regex: RegExp): void {
    const text = el.textContent || '';
    if (!regex.test(text)) return;

    regex.lastIndex = 0;

    const fragment = document.createDocumentFragment();
    let lastIndex = 0;
    let match: RegExpExecArray | null;

    while ((match = regex.exec(text)) !== null) {
        if (match.index > lastIndex) {
            fragment.appendChild(document.createTextNode(text.slice(lastIndex, match.index)));
        }
        const mark = document.createElement('mark');
        mark.className = 'search-highlight';
        mark.textContent = match[0];
        fragment.appendChild(mark);
        lastIndex = regex.lastIndex;
    }

    if (lastIndex < text.length) {
        fragment.appendChild(document.createTextNode(text.slice(lastIndex)));
    }

    el.textContent = '';
    el.appendChild(fragment);
}

/**
 * Applies search highlights across visible category names, card names, and wildcard chips.
 */
export function applySearchHighlights(
    query: string,
    highlighter: (el: Element, regex: RegExp) => void = highlightTextInElement
): void {
    if (!query) return;

    const regex = new RegExp(`(${query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi');
    const selectors = [
        '.category-item:not(.hidden) .category-name',
        '.wildcard-card:not(.hidden) .wildcard-name',
        '.wildcard-card:not(.hidden) .chip .editable-name'
    ].join(', ');

    document.querySelectorAll(selectors).forEach((el) => {
        highlighter(el, regex);
    });
}

/**
 * Filters the category/card tree by query, hydrating lazy <details> nodes on demand only when their subtree matches.
 */
export function runSearch(query: string, ctx: SearchUiContext): void {
    const normalizedQuery = query.toLowerCase().trim();
    let matchCount = 0;

    ctx.clearSearchHighlights();

    const scan = (el: HTMLElement): boolean => {
        let hasMatch = false;
        const nameEl = el.querySelector('.category-name, .wildcard-name');
        const name = nameEl ? (nameEl.textContent || '').toLowerCase() : '';

        let wildcardsMatch = false;
        if (el.classList.contains('wildcard-card')) {
            const chips = el.querySelectorAll('.chip .editable-name');
            chips.forEach((chip) => {
                if ((chip.textContent || '').toLowerCase().includes(normalizedQuery)) {
                    wildcardsMatch = true;
                }
            });
        }

        if (normalizedQuery === '' || name.includes(normalizedQuery) || wildcardsMatch) {
            hasMatch = true;
            matchCount++;
        }

        if (el.tagName === 'DETAILS') {
            const detailsEl = el as HTMLDetailsElement;
            if (normalizedQuery !== '' && detailsEl.dataset.lazy === 'true') {
                const path = detailsEl.dataset.path || '';
                const data = path ? State.getObjectByPath(path) : null;
                if (subtreeMatchesQuery(data, normalizedQuery)) {
                    ctx.hydrateCategory(detailsEl);
                }
            }

            const children = detailsEl.querySelectorAll<HTMLElement>(
                ':scope > .accordion-wrapper > .content-wrapper > .category-item, :scope > .accordion-wrapper > .content-wrapper > .grid > .wildcard-card'
            );
            let childMatched = false;
            children.forEach((child) => {
                if (scan(child)) childMatched = true;
            });

            if (childMatched) {
                hasMatch = true;
                if (normalizedQuery !== '') {
                    detailsEl.open = true;
                }
            }
        }

        if (hasMatch || normalizedQuery === '') {
            el.classList.remove('hidden');
        } else {
            el.classList.add('hidden');
        }

        return hasMatch;
    };

    const topLevel = ctx.container.querySelectorAll<HTMLElement>(':scope > .category-item');
    topLevel.forEach((el) => scan(el));

    const isMindmapActive =
        document.body.classList.contains('view-mindmap') || document.body.classList.contains('view-dual');
    if (normalizedQuery) {
        ctx.applySearchHighlights(normalizedQuery);
        if (isMindmapActive) {
            import('../modules/mindmap.js')
                .then(({ Mindmap }) => {
                    if (Mindmap.isInitialized) Mindmap.highlightSearch(normalizedQuery);
                })
                .catch(() => {});
        }
    } else if (isMindmapActive) {
        import('../modules/mindmap.js')
            .then(({ Mindmap }) => {
                if (Mindmap.isInitialized) Mindmap.highlightSearch('');
            })
            .catch(() => {});
    }

    let emptyState = document.getElementById('search-empty-state');
    if (matchCount === 0 && normalizedQuery !== '') {
        if (!emptyState) {
            emptyState = document.createElement('div');
            emptyState.id = 'search-empty-state';
            emptyState.className = 'text-center p-8 text-gray-500 animate-fade-in';
            emptyState.setAttribute('aria-live', 'polite');
            emptyState.setAttribute('aria-atomic', 'true');
            emptyState.innerHTML = `
                <div class="text-4xl mb-2 opacity-50">🔍</div>
                <p class="text-lg">No wildcards found for "<span class="font-bold text-gray-400 search-term"></span>"</p>
                <button class="clear-search-link text-indigo-400 hover:text-indigo-300 underline mt-2 text-sm">Clear search</button>
            `;
            ctx.container.appendChild(emptyState);

            const link = emptyState.querySelector<HTMLElement>('.clear-search-link');
            if (link) {
                link.onclick = () => {
                    const searchInput = document.getElementById('search-wildcards') as HTMLInputElement | null;
                    if (searchInput) {
                        searchInput.value = '';
                        searchInput.dispatchEvent(new Event('input'));
                        searchInput.focus();
                    }
                };
            }
        }
        const termSpan = emptyState.querySelector('.search-term');
        if (termSpan) termSpan.textContent = query;
        emptyState.classList.remove('hidden');
    } else if (emptyState) {
        emptyState.classList.add('hidden');
    }

    if (ctx.searchResultsCount) {
        ctx.searchResultsCount.textContent = normalizedQuery ? `${matchCount} matches` : '';
    }
}

/**
 * Focuses and expands a specific category/card path in the list view, hydrating lazy ancestors along the path.
 */
export function focusCategoryPath(
    path: string,
    ctx: Pick<SearchUiContext, 'container' | 'breadcrumbs' | 'hydrateCategory' | 'renderBreadcrumbs'>
): void {
    if (!path) {
        ctx.breadcrumbs?.classList.add('hidden');
        ctx.container.classList.remove('focus-mode');
        ctx.container.querySelectorAll('.category-item').forEach((el) => el.classList.remove('hidden'));
        return;
    }

    const rootKey = path.split('/')[0];
    ctx.container.querySelectorAll<HTMLElement>('.category-item.level-0').forEach((el) => {
        if (el.dataset.path !== rootKey) el.classList.add('hidden');
        else el.classList.remove('hidden');
    });

    ctx.renderBreadcrumbs(path);
    ctx.breadcrumbs?.classList.remove('hidden');

    const parts = path.split('/');
    let currentPath = '';
    parts.forEach((part, index) => {
        currentPath += (index > 0 ? '/' : '') + part;
        const el = ctx.container.querySelector(`[data-path="${CSS.escape(currentPath)}"]`);
        if (el && el.tagName === 'DETAILS') {
            const detailsEl = el as HTMLDetailsElement;
            ctx.hydrateCategory(detailsEl);
            detailsEl.open = true;
        }
    });

    const targetEl = ctx.container.querySelector(`[data-path="${CSS.escape(path)}"]`);
    if (targetEl) {
        targetEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
}

/**
 * Renders clickable breadcrumb items for the currently focused path.
 */
export function renderPathBreadcrumbs(path: string, breadcrumbsEl: HTMLElement | null): void {
    if (!breadcrumbsEl) return;

    const parts = path.split('/');
    let currentPath = '';
    let html = `<span class="breadcrumb-item font-semibold" data-path="">Home</span>`;

    parts.forEach((part, index) => {
        currentPath += (index > 0 ? '/' : '') + part;
        const name = part.replace(/_/g, ' ');
        const safePath = escapeHtml(currentPath);
        html += `<span class="breadcrumb-separator">/</span>`;
        if (index === parts.length - 1) {
            html += `<span class="breadcrumb-item text-indigo-400 font-bold" data-path="${safePath}">${escapeHtml(name)}</span>`;
        } else {
            html += `<span class="breadcrumb-item" data-path="${safePath}">${escapeHtml(name)}</span>`;
        }
    });

    breadcrumbsEl.innerHTML = html;

    breadcrumbsEl.querySelectorAll<HTMLElement>('.breadcrumb-item').forEach((el) => {
        el.onclick = () => {
            const targetPath = el.dataset.path;
            const event = new CustomEvent('request-focus-path', { detail: { path: targetPath } });
            document.dispatchEvent(event);
        };
    });
}
