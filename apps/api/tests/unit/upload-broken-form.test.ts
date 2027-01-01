import type { AddressInfo } from "node:net";
import express from "express";
import { afterAll, describe, expect, it } from "vitest";
import { errorHandler } from "../../src/middleware/error.js";
import { avatarUpload, preserveTenantContext } from "../../src/middleware/upload.js";

const app = express();
app.disable("x-powered-by");
app.post("/", preserveTenantContext(avatarUpload.single("file")), (_req, res) => res.json({ ok: true }));
app.use(errorHandler);
const server = app.listen(0, "127.0.0.1");
afterAll(() => {
  server.close();
});

const send = (body: string, type = "multipart/form-data; boundary=b") =>
  fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`, { method: "POST", headers: { "content-type": type }, body });
const part = (name: string) => `--b\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: image/png\r\n\r\nx`;

describe("a form that can't be read is the sender's mistake, not the server's", () => {
  it.each([
    ["a NUL in the file name", `${part("a\0b.png")}\r\n--b--\r\n`, undefined],
    ["a line break in the file name", `${part("a\r\nb.png")}\r\n--b--\r\n`, undefined],
    ["cut off in the middle", part("a.png"), undefined],
    ["no boundary", `${part("a.png")}\r\n--b--\r\n`, "multipart/form-data"]
  ])("%s: 400", async (_what, body, type) => {
    const answer = await send(body, type);
    expect(answer.status).toBe(400);
    expect(await answer.json()).toMatchObject({ message: expect.stringContaining("could not be read") });
  });
});
