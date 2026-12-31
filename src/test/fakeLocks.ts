/**
 * A small stand-in for the browser's Web Locks API (navigator.locks), enough for exclusive locks with
 * `ifAvailable` and for `query()`. jsdom has none. `otherTabHolds(name)` takes a lock the way another tab of the
 * same browser would and returns the function that releases it.
 */
export function installFakeLocks() {
  const held = new Set<string>();
  const freed = new Map<string, Array<() => void>>();
  const release = (name: string) => {
    held.delete(name);
    freed.get(name)?.shift()?.();
  };
  const manager = {
    async request<T>(name: string, options: { ifAvailable?: boolean } | ((lock: unknown) => Promise<T>), callback?: (lock: unknown) => Promise<T>): Promise<T> {
      const run = (typeof options === 'function' ? options : callback) as (lock: unknown) => Promise<T>;
      const ifAvailable = typeof options === 'function' ? false : options.ifAvailable === true;
      if (held.has(name)) {
        if (ifAvailable) return run(null);
        await new Promise<void>((resolve) => freed.set(name, [...(freed.get(name) ?? []), resolve]));
      }
      held.add(name);
      try {
        return await run({ name, mode: 'exclusive' });
      } finally {
        release(name);
      }
    },
    async query() {
      return { held: [...held].map((name) => ({ name, mode: 'exclusive' })), pending: [] };
    },
  };
  Object.defineProperty(navigator, 'locks', { configurable: true, value: manager });
  return {
    isHeld: (name: string) => held.has(name),
    heldNames: () => [...held],
    otherTabHolds(name: string): () => void {
      let done!: () => void;
      void manager.request(name, {}, () => new Promise<void>((resolve) => (done = resolve)));
      return () => done();
    },
    uninstall: () => {
      delete (navigator as { locks?: unknown }).locks;
    },
  };
}
