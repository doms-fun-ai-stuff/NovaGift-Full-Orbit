import type { ChannelLike, LockManagerLike } from './sharedReader';

/**
 * For tests: one browser's BroadcastChannel and Web Locks, in memory. Every window (or page) opened with the same
 * fake is in the same browser; messages are copied as the real channel does, and never reach their sender.
 */
export function fakeBrowser() {
  const listeners = new Map<string, Set<FakeChannel>>();
  /** Every message posted on any channel, as the receiving windows get it (serialized). */
  const posted: string[] = [];
  /** While muted, every message is lost: a window that holds the lock goes silent, as a frozen or stopped tab does. */
  const control = { muted: false };
  class FakeChannel implements ChannelLike {
    onmessage: ((event: { data: unknown }) => void) | null = null;
    private closed = false;
    constructor(private readonly name: string) {
      if (!listeners.has(name)) listeners.set(name, new Set());
      listeners.get(name)!.add(this);
    }
    postMessage(message: unknown) {
      const copy = JSON.stringify(message);
      posted.push(copy);
      if (control.muted) return;
      for (const other of listeners.get(this.name) ?? []) {
        if (other !== this) queueMicrotask(() => other.closed || other.onmessage?.({ data: JSON.parse(copy) }));
      }
    }
    close() {
      this.closed = true;
      listeners.get(this.name)?.delete(this);
    }
  }
  type Waiter = { grant: () => void };
  const queues = new Map<string, Waiter[]>();
  const locks: LockManagerLike = {
    request(name, options, callback) {
      return new Promise((resolve, reject) => {
        const queue = queues.get(name) ?? [];
        queues.set(name, queue);
        const waiter: Waiter = {
          grant: () => {
            Promise.resolve(callback({ name }))
              .then(resolve, reject)
              .finally(() => {
                queue.shift();
                queue[0]?.grant();
              });
          },
        };
        options.signal?.addEventListener('abort', () => {
          const at = queue.indexOf(waiter);
          if (at > 0) {
            queue.splice(at, 1);
            reject(new DOMException('aborted', 'AbortError'));
          }
        });
        queue.push(waiter);
        if (queue.length === 1) waiter.grant();
      });
    },
  };
  return {
    env: { locks, channel: (name: string) => new FakeChannel(name) },
    /** To install as globalThis.BroadcastChannel. */
    BroadcastChannel: FakeChannel,
    locks,
    posted,
    /** Silences every window: the one holding the lock keeps it but nothing it reads reaches the others. */
    mute: (muted = true) => {
      control.muted = muted;
    },
    /** Posts a raw message on a channel, as any script of the same origin could. */
    forge: (name: string, message: unknown) => {
      const sender = new FakeChannel(name);
      sender.postMessage(message);
      sender.close();
    },
  };
}
