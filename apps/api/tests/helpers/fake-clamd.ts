/** A stand-in for the virus scanner that speaks clamd's protocol over a real socket and keeps nothing of what it is sent. It finds the EICAR text anywhere, a locked first entry
 *  of a ZIP, and the deep sample of virus-scan-samples.ts, like the real one with the settings of docker-compose.yml. */
import net from "node:net";
import { deepZip, eicar } from "../../src/services/virus-scan-samples.js";

const NEEDLE = eicar();
const DEEP = deepZip().subarray(0, 40);

export interface FakeClamd {
  port: number;
  /** Bytes of the last file it was sent. */
  seen: () => number;
  /** How many files it was sent. */
  asked: () => number;
  /** What it does: scans; takes the bytes and closes without an answer; finds nothing; never answers; or keeps its answers until `answer`. */
  mode: "SCANS" | "DIES" | "BLIND" | "SILENT" | "KEEPS";
  /** Sends the answers that were kept, and how many. */
  answer: () => number;
  version: string;
  /** The largest file it takes, in bytes. It says so of a larger one. */
  most: number;
  close: () => Promise<void>;
  /** On the same port again. */
  open: () => Promise<void>;
}

export async function fakeClamd(): Promise<FakeClamd> {
  let [last, files] = [0, 0];
  const sockets = new Set<net.Socket>();
  let kept: (() => void)[] = [];
  const verdict = (head: Buffer, found: boolean): string => {
    if (state.mode === "BLIND") return "stream: OK\0";
    if (last > state.most) return "INSTREAM size limit exceeded. ERROR\0";
    if (found) return "stream: Eicar-Test-Signature FOUND\0";
    if (head.subarray(0, 40).equals(DEEP)) return "stream: Heuristics.Limits.Exceeded.MaxRecursion FOUND\0";
    if (head.readUInt32LE(0) === 0x04034b50 && (head[6] & 1) === 1) return "stream: Heuristics.Encrypted.Zip FOUND\0";
    return "stream: OK\0";
  };
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => undefined);
    let held: Buffer = Buffer.alloc(0);
    let streaming = false;
    let [head, tail, found, size]: [Buffer, Buffer, boolean, number] = [Buffer.alloc(0), Buffer.alloc(0), false, 0];
    socket.on("data", (data: Buffer) => {
      held = Buffer.concat([held, data]);
      if (!streaming) {
        const text = held.toString("latin1", 0, 10);
        if (text.startsWith("zVERSION")) return void socket.end(`${state.version}\0`);
        if (text.startsWith("zPING")) return void socket.end("PONG\0");
        if (held.length < 10) return;
        streaming = true;
        held = held.subarray(10);
      }
      while (held.length >= 4) {
        const length = held.readUInt32BE(0);
        if (length === 0) {
          [last, files] = [size, files + 1];
          if (state.mode === "SILENT") return;
          const say = () => void socket.end(verdict(Buffer.concat([head, Buffer.alloc(64)]), found));
          if (state.mode === "KEEPS") return void kept.push(say);
          return void (state.mode === "DIES" ? socket.destroy() : say());
        }
        if (held.length < 4 + length) return;
        const piece = held.subarray(4, 4 + length);
        held = held.subarray(4 + length);
        if (head.length < 64) head = Buffer.concat([head, piece]).subarray(0, 64);
        found ||= Buffer.concat([tail, piece]).includes(NEEDLE);
        tail = Buffer.from(piece.subarray(Math.max(0, piece.length - NEEDLE.length)));
        size += length;
      }
    });
  });
  const listen = (port: number) => new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  await listen(0);
  const port = (server.address() as net.AddressInfo).port;
  const state: FakeClamd = {
    port,
    seen: () => last,
    asked: () => files,
    mode: "SCANS",
    most: Infinity,
    answer: () => {
      const now = kept;
      kept = [];
      for (const say of now) say();
      return now.length;
    },
    version: `ClamAV 1.5.5/28210/${new Date().toUTCString().replace(/^(\w+), (\d+) (\w+) (\d+) ([\d:]+) GMT$/, "$1 $3 $2 $5 $4")}`,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        for (const socket of sockets) socket.destroy();
      }),
    open: async () => {
      if (!server.listening) await listen(port);
    }
  };
  return state;
}
