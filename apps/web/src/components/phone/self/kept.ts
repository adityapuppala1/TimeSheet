/** useState that outlives its card: a closed setting sheet, or a turned phone, takes the card off the page but not this. */
import { createContext, useCallback, useContext, useState, useSyncExternalStore } from "react";

export function createKeptStore() {
  const values = new Map<string, unknown>();
  const listeners = new Set<() => void>();
  return {
    read: <T>(key: string, initial: T): T => (values.has(key) ? (values.get(key) as T) : initial),
    write: (key: string, value: unknown) => {
      values.set(key, value);
      listeners.forEach((tell) => tell());
    },
    subscribe: (tell: () => void) => {
      listeners.add(tell);
      return () => {
        listeners.delete(tell);
      };
    }
  };
}

export const KeptContext = createContext<ReturnType<typeof createKeptStore> | null>(null);

/** Without a store above it, it lives as long as the card does. */
export function useKept<T>(key: string, initial: T): [T, (value: T) => void] {
  const above = useContext(KeptContext);
  const [own] = useState(createKeptStore);
  const store = above ?? own;
  const value = useSyncExternalStore(store.subscribe, () => store.read(key, initial));
  const set = useCallback((next: T) => store.write(key, next), [store, key]);
  return [value, set];
}
