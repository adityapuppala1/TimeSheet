/** A push service of our own on this machine, and a browser that subscribed to it: what arrives is opened as the browser would open it (RFC 8291). */
import { createDecipheriv, createECDH, hkdfSync, randomBytes, randomUUID } from "node:crypto";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";

const derive = (secret: Buffer, salt: Buffer, info: Buffer, size: number) => Buffer.from(hkdfSync("sha256", secret, salt, info, size));

export class FakeBrowser {
  private readonly ecdh = createECDH("prime256v1");
  private readonly auth = randomBytes(16);
  constructor(readonly endpoint: string) {
    this.ecdh.generateKeys();
  }
  /** What PushSubscription.toJSON() gives. */
  get subscription() {
    return { endpoint: this.endpoint, expirationTime: null, keys: { p256dh: this.ecdh.getPublicKey().toString("base64url"), auth: this.auth.toString("base64url") } };
  }
  open(message: Buffer): Record<string, string> {
    const point = message.subarray(21, 21 + message[20]);
    const sealed = message.subarray(21 + message[20]);
    const secret = derive(this.ecdh.computeSecret(point), this.auth, Buffer.concat([Buffer.from("WebPush: info\0"), this.ecdh.getPublicKey(), point]), 32);
    const [key, nonce] = [derive(secret, message.subarray(0, 16), Buffer.from("Content-Encoding: aes128gcm\0"), 16), derive(secret, message.subarray(0, 16), Buffer.from("Content-Encoding: nonce\0"), 12)];
    const decipher = createDecipheriv("aes-128-gcm", key, nonce);
    decipher.setAuthTag(sealed.subarray(-16));
    const record = Buffer.concat([decipher.update(sealed.subarray(0, -16)), decipher.final()]);
    return JSON.parse(record.subarray(0, record.lastIndexOf(2)).toString()) as Record<string, string>;
  }
}

export interface Arrived {
  path: string;
  headers: IncomingHttpHeaders;
  body: Buffer;
}

export class FakePushService {
  readonly arrived: Arrived[] = [];
  /** Answers for the next requests, one after the other. Then 201. */
  readonly answers: { status: number; headers?: Record<string, string> }[] = [];
  private server!: Server;
  origin = "";

  async start(): Promise<void> {
    this.server = createServer((req, res) => {
      const pieces: Buffer[] = [];
      req.on("data", (piece: Buffer) => pieces.push(piece));
      req.on("end", () => {
        this.arrived.push({ path: req.url ?? "", headers: req.headers, body: Buffer.concat(pieces) });
        const { status, headers } = this.answers.shift() ?? { status: 201 };
        res.writeHead(status, headers).end();
      });
    });
    await new Promise<void>((resolve) => this.server.listen(0, "127.0.0.1", resolve));
    this.origin = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }
  stop = (): Promise<void> => new Promise((resolve) => this.server.close(() => resolve()));
  browser = (): FakeBrowser => new FakeBrowser(`${this.origin}/${randomUUID()}`);
  /** What this browser was told, opened, and forgotten here. */
  take(browser: FakeBrowser): Record<string, string>[] {
    const path = new URL(browser.endpoint).pathname;
    const mine = this.arrived.filter((a) => a.path === path);
    for (const one of mine) this.arrived.splice(this.arrived.indexOf(one), 1);
    return mine.map((a) => browser.open(a.body));
  }
}
