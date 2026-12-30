/** A mail server and a push service that keep what they get. Nothing goes on from here. */
import { writeFileSync } from "node:fs";
import { createServer } from "node:http";
import net from "node:net";
import { join } from "node:path";

const listening = (server, port) => new Promise((ready) => server.listen(port, "127.0.0.1", () => ready(() => server.close())));

/** As much of SMTP as nodemailer needs. */
export function mailSink(port, folder) {
  let count = 0;
  return listening(
    net.createServer((socket) => {
      let [all, data] = ["", false];
      const say = (words) => socket.write(`${words}\r\n`);
      say("220 sink");
      socket.setEncoding("latin1");
      socket.on("error", () => {});
      socket.on("data", (part) => {
        all += part;
        for (;;) {
          const end = all.indexOf(data ? "\r\n.\r\n" : "\r\n");
          if (end < 0) return;
          const words = all.slice(0, end);
          all = all.slice(end + (data ? 5 : 2));
          if (data) {
            writeFileSync(join(folder, `${String(++count).padStart(4, "0")}.eml`), words, "latin1");
            data = false;
            say("250 kept");
          } else if (/^DATA/i.test(words)) {
            data = true;
            say("354 go on");
          } else if (/^QUIT/i.test(words)) {
            say("221 bye");
            socket.end();
          } else say("250 ok");
        }
      });
    }),
    port
  );
}
export function pushSink(port, folder) {
  let count = 0;
  return listening(
    createServer((request, response) => {
      const parts = [];
      request.on("data", (part) => parts.push(part));
      request.on("end", () => {
        writeFileSync(join(folder, `${String(++count).padStart(4, "0")}.bin`), Buffer.concat([Buffer.from(`${request.method} ${request.url}\n${JSON.stringify(request.headers)}\n\n`), ...parts]));
        response.writeHead(201).end();
      });
    }),
    port
  );
}
