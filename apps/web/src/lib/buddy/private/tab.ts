/**
 * WHAT: one tab holds the keys. Two tabs that both wrote would use the same key of the ratchet twice, and messages would be lost.
 *
 * USE: `takeTab(name, { onLost })` before anything is opened. null: another tab has it ("Use it here" asks again with `force`). `onLost` has
 * to close everything at once, in the same step. `release` when Private chat is closed.
 *
 * A TAB THAT WAS FROZEN wakes up in the middle of its work and hears later that it was cut off. So `Olm` asks the browser itself, with `held`,
 * around each piece of work, and the engine asks once more (`Olm.mustHold`) right before it sends.
 */

/** A tab that is asked to give up its keys has this long to finish. Then it is cut off. */
const WAIT_MS = 2000;

export interface Tab {
  /** Whether this tab still has the lock, as the browser knows it. Takes well under a millisecond. */
  held(): Promise<boolean>;
  release(): void;
}

/** The browser's name for the page that holds the lock. */
const holder = async (name: string) => (await navigator.locks.query()).held?.find((lock) => lock.name === name)?.clientId;

/**
 * The browser's name for this page, through a lock that nobody else can know. Asked BEFORE the real lock: a page that froze just after it got that
 * one would find the name of the tab that has taken it since, and hold itself for that tab.
 */
const nameOfThisPage = () => {
  const name = crypto.randomUUID();
  return navigator.locks.request(name, () => holder(name));
};

/** null: another tab has it. Throws when it was asked to wait and got nothing. */
function hold(name: string, me: string | undefined, request: LockOptions, channel: BroadcastChannel, onLost: () => void): Promise<Tab | null> {
  return new Promise((resolve, reject) => {
    let mine = false;
    let free: () => void = () => undefined;
    // The browser keeps the lock for this tab until this promise ends.
    const kept = new Promise<void>((done) => {
      free = done;
    });
    const release = () => {
      mine = false;
      channel.close();
      free();
    };
    const answer = (lock: Lock | null) => {
      if (!lock) {
        resolve(null);
        return undefined;
      }
      mine = true;
      channel.onmessage = () => {
        onLost();
        release();
      };
      const held = async () => {
        const now = await holder(name);
        return mine && now !== undefined && now === me;
      };
      resolve({ held, release });
      return kept;
    };
    navigator.locks.request(name, request, answer).catch((error) => {
      // Another tab took the lock away from this one.
      if (mine) {
        mine = false;
        onLost();
      } else reject(error);
    });
  });
}

export async function takeTab(name: string, options: { force?: boolean; onLost: () => void }): Promise<Tab | null> {
  const me = await nameOfThisPage();
  const channel = new BroadcastChannel(name);
  if (!options.force) {
    const got = await hold(name, me, { ifAvailable: true }, channel, options.onLost);
    if (!got) channel.close();
    return got;
  }
  channel.postMessage("give");
  try {
    return await hold(name, me, { signal: AbortSignal.timeout(WAIT_MS) }, channel, options.onLost);
  } catch {
    return hold(name, me, { steal: true }, channel, options.onLost);
  }
}
