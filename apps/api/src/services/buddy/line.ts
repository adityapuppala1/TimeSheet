/**
 * WHOEVER CHANGES A CHAT WAITS HERE, one line for each chat, before a transaction is opened. In the database they would wait for the
 * chat's lock, each with a connection in its hand, and a workspace has only a few of those (PER_TENANT_CONNECTION_LIMIT): one busy group
 * would leave none for everybody else. So of this server at most one connection waits for one chat.
 *
 * In memory: two copies of the server have two lines, and the database's lock decides between them as before.
 */
import { AppError } from "../../middleware/error.js";

export const buddyBusy = () => new AppError(503, "This chat is busy. Try again.", { code: "BUDDY_BUSY" });

/** A place in line costs little, but whoever is this far back would only wait to be refused. */
export const LINE_MOST = 100;
/** Shorter than a browser waits for its answer. */
const WAIT_MS = 8_000;

interface Waiting {
  go: () => void;
}
/** Those who wait. A chat with somebody at work and nobody waiting has an empty list; an idle chat has none. */
const lines = new Map<string, Waiting[]>();

function wait(line: Waiting[], waitMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const place: Waiting = {
      go: () => {
        clearTimeout(timer);
        resolve();
      }
    };
    const timer = setTimeout(() => {
      line.splice(line.indexOf(place), 1);
      reject(buddyBusy());
    }, waitMs);
    line.push(place);
  });
}

/** Runs `work` when everybody who came earlier for this key is done. 503 BUDDY_BUSY when the line is full, or takes too long. */
export async function inLine<T>(key: string, work: () => Promise<T>, waitMs = WAIT_MS): Promise<T> {
  const line = lines.get(key);
  if (line === undefined) lines.set(key, []);
  else if (line.length >= LINE_MOST) throw buddyBusy();
  else await wait(line, waitMs);
  try {
    return await work();
  } finally {
    // The place is handed on, so nobody who comes just now goes first.
    const next = lines.get(key)?.shift();
    if (next) next.go();
    else lines.delete(key);
  }
}
/** For tests: nothing may be left behind. */
export const linesOpen = (): number => lines.size;
