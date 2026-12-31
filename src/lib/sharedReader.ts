/**
 * One reader per browser for data that several windows of the same browser show (Studio's money figures).
 * The windows of one browser, signed in with the same wallet on the same project, elect one reader with the
 * Web Locks API; it hands every result to the others over a BroadcastChannel, so together they cost about
 * what one window costs. Only visible windows stand for reading, so the reader is always one the host can see.
 *
 * Where either API is missing (older browsers, the unit-test environment), every window reads for itself, as
 * before. Nothing crosses wallets or projects: the lock and the channel are named after both, and a message that
 * names another wallet or project is ignored. Callers send only what their page already shows, never the
 * session token.
 */
export type SharedScope = { wallet: string; projectId: string };

export interface LockManagerLike {
  request(name: string, options: { signal?: AbortSignal }, callback: (lock: unknown) => Promise<unknown>): Promise<unknown>;
}
export interface ChannelLike {
  onmessage: ((event: { data: unknown }) => void) | null;
  postMessage(message: unknown): void;
  close(): void;
}
/** The browser's APIs (found by default); null where missing. */
export type SharedReaderEnv = { locks?: LockManagerLike | null; channel?: ((name: string) => ChannelLike) | null };

export interface SharedReaderHandlers<T> {
  /** A result another window of this browser read (or a host action's result there). */
  onMessage(payload: T): void;
  /** This window became the reader (true) or stopped being it (false). */
  onLeadChange(leading: boolean): void;
  /** Another window opened while this one reads: send it the latest result. */
  onPeerJoined?(): void;
}

export interface SharedReader<T> {
  /** This window reads for the browser. */
  readonly leading: boolean;
  /** Results are shared with other windows (false: this window reads for itself). */
  readonly shared: boolean;
  publish(payload: T): void;
  /** Stand for reading (a visible window) or step back (hidden). */
  setCandidate(want: boolean): void;
  close(): void;
}

const APP = 'novagift-studio-money';
type Envelope = { app: typeof APP; v: 1; wallet: string; projectId: string; kind: 'hello' | 'data'; payload?: unknown };

function browserEnv(): SharedReaderEnv {
  const locks = (globalThis.navigator as (Navigator & { locks?: LockManagerLike }) | undefined)?.locks;
  const Channel = typeof globalThis.BroadcastChannel === 'function' ? globalThis.BroadcastChannel : null;
  return {
    locks: locks && typeof locks.request === 'function' ? locks : null,
    channel: Channel ? (name: string) => new Channel(name) as unknown as ChannelLike : null,
  };
}

/** Every window reads for itself: the fallback. */
function solo<T>(handlers: SharedReaderHandlers<T>): SharedReader<T> {
  let leading = false;
  let closed = false;
  const lead = (value: boolean) => {
    if (value === leading) return;
    leading = value;
    handlers.onLeadChange(value);
  };
  return {
    get leading() {
      return leading;
    },
    shared: false,
    publish() {},
    setCandidate: (want) => lead(want && !closed),
    close: () => {
      closed = true;
      lead(false);
    },
  };
}

export function openSharedReader<T>(scope: SharedScope, handlers: SharedReaderHandlers<T>, env: SharedReaderEnv = browserEnv()): SharedReader<T> {
  const locks = env.locks ?? null;
  if (!locks || !env.channel) return solo(handlers);
  const name = `${APP}:${scope.wallet}:${scope.projectId}`;
  let channel: ChannelLike;
  try {
    channel = env.channel(name);
  } catch {
    return solo(handlers);
  }

  let leading = false;
  let candidate = false;
  let closed = false;
  let waiting: AbortController | null = null;
  let release: (() => void) | null = null;
  /** The browser refused a lock request (not our own step back): this window reads for itself from then on. */
  let alone = false;

  const lead = (value: boolean) => {
    if (value === leading) return;
    leading = value;
    handlers.onLeadChange(value);
  };
  const envelope = (kind: Envelope['kind'], payload?: unknown): Envelope => ({ app: APP, v: 1, wallet: scope.wallet, projectId: scope.projectId, kind, payload });
  const post = (message: Envelope) => {
    try {
      channel.postMessage(message);
    } catch {
      // A closed channel or a value the browser cannot copy: the other windows read for themselves.
    }
  };
  const ours = (data: unknown): data is Envelope => {
    const m = data as Partial<Envelope> | null;
    return !!m && m.app === APP && m.v === 1 && m.wallet === scope.wallet && m.projectId === scope.projectId;
  };

  channel.onmessage = ({ data }) => {
    if (closed || !ours(data)) return;
    if (data.kind === 'hello') {
      if (leading) handlers.onPeerJoined?.();
    } else if (data.kind === 'data') {
      handlers.onMessage(data.payload as T);
    }
  };

  const stand = () => {
    if (alone) {
      lead(candidate);
      return;
    }
    if (waiting || release || closed) return;
    const controller = new AbortController();
    waiting = controller;
    locks
      .request(name, { signal: controller.signal }, () => {
        if (waiting === controller) waiting = null;
        if (controller.signal.aborted || closed || !candidate) return Promise.resolve();
        return new Promise<void>((resolve) => {
          release = resolve;
          lead(true);
        });
      })
      .catch(() => {
        if (waiting === controller) waiting = null;
        // Stepped back before the lock came: nothing to release. Any other refusal (a browser that denies Web Locks
        // to this page): read alone rather than wait for a lock that never comes.
        if (controller.signal.aborted || closed) return;
        alone = true;
        lead(candidate);
      });
  };
  const stepBack = () => {
    if (alone) {
      lead(false);
      return;
    }
    waiting?.abort();
    waiting = null;
    const held = release;
    release = null;
    held?.();
    lead(false);
  };

  post(envelope('hello'));
  return {
    get leading() {
      return leading;
    },
    shared: true,
    publish: (payload) => {
      if (!closed) post(envelope('data', payload));
    },
    setCandidate: (want) => {
      candidate = want && !closed;
      if (candidate) stand();
      else stepBack();
    },
    close: () => {
      closed = true;
      candidate = false;
      stepBack();
      channel.onmessage = null;
      channel.close();
    },
  };
}
