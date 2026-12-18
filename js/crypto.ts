export interface EncryptedPayload {
    encrypted: ArrayBuffer | Uint8Array;
    iv: Uint8Array;
}

let key: CryptoKey | null = null;

async function getKey(): Promise<CryptoKey> {
    if (key) {
        return key;
    }

    const storedKey = await getKeyFromDB();
    if (storedKey) {
        key = storedKey;
        return key;
    }

    key = await crypto.subtle.generateKey(
        {
            name: 'AES-GCM',
            length: 256
        },
        false,
        ['encrypt', 'decrypt']
    );

    await setKeyInDB(key);
    return key;
}

export async function encrypt(data: string | null | undefined): Promise<{ encrypted: ArrayBuffer; iv: Uint8Array } | null> {
    if (!data) {
        return null;
    }

    const encryptionKey = await getKey();
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const encodedData = new TextEncoder().encode(data);

    const encryptedData = await crypto.subtle.encrypt(
        {
            name: 'AES-GCM',
            iv
        },
        encryptionKey,
        encodedData
    );

    return {
        encrypted: encryptedData,
        iv
    };
}

export async function decrypt(encryptedData: EncryptedPayload | null | undefined): Promise<string | null> {
    if (!encryptedData) {
        return null;
    }

    const decryptionKey = await getKey();

    try {
        const iv = new Uint8Array(encryptedData.iv);
        const cipher = encryptedData.encrypted instanceof ArrayBuffer
            ? encryptedData.encrypted
            : new Uint8Array(encryptedData.encrypted);

        const decrypted = await crypto.subtle.decrypt(
            {
                name: 'AES-GCM',
                iv
            },
            decryptionKey,
            cipher
        );

        return new TextDecoder().decode(decrypted);
    } catch (error) {
        // Keep shared master key intact so sibling provider keys remain decryptable.
        console.warn('Decryption failed for stored entry:', error);
        return null;
    }
}

function openDB(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
        const request = indexedDB.open('CryptoDB', 1);

        request.onupgradeneeded = (event) => {
            const db = (event.target as IDBOpenDBRequest).result;
            if (!db.objectStoreNames.contains('keys')) {
                db.createObjectStore('keys', { keyPath: 'id' });
            }
        };

        request.onsuccess = (event) => {
            resolve((event.target as IDBOpenDBRequest).result);
        };

        request.onerror = (event) => {
            reject((event.target as IDBOpenDBRequest).error);
        };
    });
}

async function getKeyFromDB(): Promise<CryptoKey | null> {
    const db = await openDB();
    try {
        const transaction = db.transaction('keys', 'readonly');
        const store = transaction.objectStore('keys');
        const request = store.get('encryptionKey');

        return await new Promise<CryptoKey | null>((resolve) => {
            request.onsuccess = (event) => {
                const record = (event.target as IDBRequest<{ id: string; key: CryptoKey } | undefined>).result;
                resolve(record ? record.key : null);
            };
            request.onerror = () => resolve(null);
        });
    } finally {
        db.close();
    }
}

async function setKeyInDB(keyToStore: CryptoKey): Promise<void> {
    const db = await openDB();
    try {
        await new Promise<void>((resolve, reject) => {
            const transaction = db.transaction('keys', 'readwrite');
            const store = transaction.objectStore('keys');
            store.put({ id: 'encryptionKey', key: keyToStore });
            transaction.oncomplete = () => resolve();
            transaction.onerror = (e) => reject((e.target as IDBTransaction).error);
        });
    } finally {
        db.close();
    }
}

export async function clearKeyFromDB(): Promise<void> {
    const db = await openDB();
    try {
        await new Promise<void>((resolve, reject) => {
            const transaction = db.transaction('keys', 'readwrite');
            const store = transaction.objectStore('keys');
            store.delete('encryptionKey');
            transaction.oncomplete = () => resolve();
            transaction.onerror = (e) => reject((e.target as IDBTransaction).error);
        });
    } finally {
        db.close();
        key = null;
    }
}
