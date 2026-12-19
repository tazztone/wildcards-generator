import DOMPurify from 'dompurify';

export interface NotificationButton {
    text: string;
    class?: string;
    onClick: () => void;
}

export interface NotificationDialogElements {
    dialog: HTMLDialogElement;
    dialogMessage: HTMLElement;
    dialogConfirmButtons: HTMLElement;
    dialogConfirm: HTMLButtonElement;
    dialogCancel: HTMLButtonElement;
    dialogClose: HTMLButtonElement;
}

export interface ConfirmDialogOptions {
    confirmText?: string;
    cancelText?: string;
    danger?: boolean;
    rememberKey?: string | null;
}

export type ToastType = 'success' | 'error' | 'info' | 'warning';

/**
 * Displays a modal notification, confirmation, or prompt dialog.
 */
export function showNotificationDialog(
    elements: NotificationDialogElements,
    message: string,
    isConfirmation = false,
    onConfirm: ((inputValue: string | null) => void) | null = null,
    withInput = false,
    customButtons: NotificationButton[] | null = null
): void {
    if (!elements?.dialog || !elements?.dialogMessage) {
        console.warn('[UI] Notification triggered before dialog elements initialized:', message);
        return;
    }

    elements.dialogMessage.innerHTML = '';
    let inputElement: HTMLInputElement | null = null;

    const isHtmlMessage = /^<(?:div|p|span|ul|ol|li|strong|em|b|i|br|h[1-6]|table|section|label|button|form|input|select|textarea)\b/i.test(
        message.trim()
    );
    if (isHtmlMessage) {
        elements.dialogMessage.classList.remove('whitespace-pre-wrap');
        const purifier = (typeof window !== 'undefined' && window.DOMPurify) || DOMPurify;
        if (purifier && typeof purifier.sanitize === 'function') {
            elements.dialogMessage.innerHTML = purifier.sanitize(message);
        } else {
            elements.dialogMessage.textContent = message;
        }
    } else {
        elements.dialogMessage.classList.add('whitespace-pre-wrap');
        const p = document.createElement('p');
        p.textContent = message;
        elements.dialogMessage.appendChild(p);
    }

    if (withInput) {
        inputElement = document.createElement('input');
        inputElement.type = 'text';
        inputElement.className = 'bg-gray-900 border border-gray-600 rounded-md p-2 text-sm w-full mt-2';
        elements.dialogMessage.appendChild(inputElement);
        setTimeout(() => {
            if (elements.dialog.open) inputElement?.focus();
        }, 100);
    }

    elements.dialogConfirmButtons.classList.toggle('hidden', !isConfirmation && !customButtons);
    elements.dialogClose.classList.toggle('hidden', isConfirmation || Boolean(customButtons));

    if (customButtons) {
        elements.dialogConfirmButtons.innerHTML = '';
        customButtons.forEach((btn) => {
            const b = document.createElement('button');
            b.textContent = btn.text;
            b.className = btn.class || 'bg-gray-600 hover:bg-gray-700 text-white font-bold py-2 px-4 rounded';
            b.onclick = btn.onClick;
            elements.dialogConfirmButtons.appendChild(b);
        });
    } else {
        if (
            elements.dialogConfirmButtons.children.length === 0 ||
            !elements.dialogConfirmButtons.contains(elements.dialogConfirm)
        ) {
            elements.dialogConfirmButtons.innerHTML = '';
            elements.dialogConfirmButtons.appendChild(elements.dialogCancel);
            elements.dialogConfirmButtons.appendChild(elements.dialogConfirm);
        }

        elements.dialogConfirm.onclick = () => {
            elements.dialog.close('confirm');
            if (onConfirm) onConfirm(inputElement ? inputElement.value : null);
        };
        elements.dialogCancel.onclick = () => elements.dialog.close('cancel');
    }

    elements.dialogClose.onclick = () => elements.dialog.close('close');

    elements.dialog.showModal();

    const firstInput = elements.dialog.querySelector<HTMLElement>(
        'input:not([type="hidden"]), textarea, select'
    );
    if (firstInput) {
        setTimeout(() => {
            if (elements.dialog.open) firstInput.focus();
        }, 50);
    }
}

/**
 * Displays a transient or persistent toast notification, rendering inside any open <dialog> so it stays above the top-layer backdrop.
 */
export function showToastNotification(
    toastContainer: HTMLElement | null,
    message: string,
    type: ToastType = 'info',
    duration = 3000
): HTMLElement {
    const toast = document.createElement('div');
    toast.className = `toast ${type}`;

    if (type === 'info' && duration === 0) {
        const loader = document.createElement('div');
        loader.className = 'loader-small';
        toast.appendChild(loader);
    }

    const msgSpan = document.createElement('span');
    msgSpan.className = 'toast-message';
    msgSpan.textContent = message;
    toast.appendChild(msgSpan);

    const openDialog = document.querySelector('dialog[open]');
    if (openDialog) {
        let dialogToastContainer = openDialog.querySelector('.dialog-toast-container');
        if (!dialogToastContainer) {
            dialogToastContainer = document.createElement('div');
            dialogToastContainer.className = 'dialog-toast-container toast-container';
            dialogToastContainer.setAttribute('aria-live', 'polite');
            openDialog.appendChild(dialogToastContainer);
        }
        dialogToastContainer.appendChild(toast);
    } else if (toastContainer) {
        toastContainer.appendChild(toast);
    }

    if (duration > 0) {
        setTimeout(() => {
            toast.classList.add('fade-out');
            setTimeout(() => toast.remove(), 300);
        }, duration);
    }

    return toast;
}

/**
 * Displays a promise-based confirmation dialog with optional "Don't ask again" persistence.
 */
export function showConfirmModal(
    title: string,
    message: string,
    options: ConfirmDialogOptions = {}
): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
        const {
            confirmText = 'Confirm',
            cancelText = 'Cancel',
            danger = false,
            rememberKey = null
        } = options;

        if (rememberKey && localStorage.getItem(rememberKey) === 'true') {
            resolve(true);
            return;
        }

        const dialog = document.createElement('dialog');
        dialog.className =
            'confirm-dialog bg-gray-800 rounded-lg p-0 shadow-xl border border-gray-700 max-w-sm w-full backdrop:bg-black/50 backdrop:backdrop-blur-sm';

        const headerDiv = document.createElement('div');
        headerDiv.className = 'p-4 border-b border-gray-700/50';
        const h3 = document.createElement('h3');
        h3.className = 'text-lg font-bold text-gray-100';
        h3.textContent = title;
        headerDiv.appendChild(h3);

        const bodyDiv = document.createElement('div');
        bodyDiv.className = 'p-4 text-gray-300 text-sm';
        const p = document.createElement('p');
        p.className = 'whitespace-pre-wrap';
        p.textContent = message;
        bodyDiv.appendChild(p);

        if (rememberKey) {
            const label = document.createElement('label');
            label.className = 'flex items-center gap-2 mt-4 cursor-pointer text-gray-400 hover:text-gray-300 select-none';
            const input = document.createElement('input');
            input.type = 'checkbox';
            input.id = 'confirm-remember-choice';
            input.className = 'w-3.5 h-3.5 bg-gray-700 border-gray-600 rounded text-indigo-500 focus:ring-indigo-500';
            const span = document.createElement('span');
            span.textContent = "Don't ask again";
            label.appendChild(input);
            label.appendChild(span);
            bodyDiv.appendChild(label);
        }

        const footerDiv = document.createElement('div');
        footerDiv.className = 'p-3 bg-gray-900/50 flex justify-end gap-2 rounded-b-lg';
        const cancelBtn = document.createElement('button');
        cancelBtn.className = 'px-3 py-1.5 rounded text-sm text-gray-400 hover:text-white hover:bg-gray-700 transition-colors';
        cancelBtn.id = 'btn-cancel';
        cancelBtn.textContent = cancelText;
        const confirmBtn = document.createElement('button');
        confirmBtn.className = `px-3 py-1.5 rounded text-sm font-medium text-white ${danger ? 'bg-red-600 hover:bg-red-700' : 'bg-indigo-600 hover:bg-indigo-700'} transition-colors`;
        confirmBtn.id = 'btn-confirm';
        confirmBtn.textContent = confirmText;
        footerDiv.appendChild(cancelBtn);
        footerDiv.appendChild(confirmBtn);

        dialog.appendChild(headerDiv);
        dialog.appendChild(bodyDiv);
        dialog.appendChild(footerDiv);

        document.body.appendChild(dialog);
        dialog.showModal();

        const handleClose = (result: boolean) => {
            if (rememberKey) {
                const remember = dialog.querySelector<HTMLInputElement>('#confirm-remember-choice')?.checked;
                if (result && remember) {
                    localStorage.setItem(rememberKey, 'true');
                }
            }

            dialog.close();
            dialog.remove();
            resolve(result);
        };

        cancelBtn.addEventListener('click', () => handleClose(false));
        confirmBtn.addEventListener('click', () => handleClose(true));
        dialog.addEventListener('cancel', () => handleClose(false));

        confirmBtn.focus();
    });
}
