/**
 * WHAT: which device this browser is, and for whom. In IndexedDB, because the service worker (public/sw.js, readDevice) must read it: it shows the words of a push
 * only when the push is for this device. Three ids, nothing else.
 */
export interface DeviceRecord {
  id: string;
  userId: string;
  endpoint: string;
}

const NAME = "timesphere-push";
const STORE = "device";
const HERE = "here";

function inStore<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const opening = indexedDB.open(NAME, 1);
    opening.onupgradeneeded = () => opening.result.createObjectStore(STORE);
    opening.onerror = () => reject(opening.error ?? new Error("The browser's storage can't be used."));
    opening.onsuccess = () => {
      const db = opening.result;
      const asked = work(db.transaction(STORE, mode).objectStore(STORE));
      asked.onsuccess = () => {
        db.close();
        resolve(asked.result);
      };
      asked.onerror = () => {
        db.close();
        reject(asked.error ?? new Error("The browser's storage can't be used."));
      };
    };
  });
}

/** null: nobody, or no storage (a private window). */
export const readRecord = (): Promise<DeviceRecord | null> => inStore<DeviceRecord | undefined>("readonly", (s) => s.get(HERE) as IDBRequest<DeviceRecord | undefined>).then((r) => r ?? null, () => null);
export const writeRecord = (record: DeviceRecord): Promise<void> => inStore("readwrite", (s) => s.put(record, HERE)).then(() => undefined);
export const clearRecord = (): Promise<void> => inStore("readwrite", (s) => s.delete(HERE)).then(() => undefined, () => undefined);
