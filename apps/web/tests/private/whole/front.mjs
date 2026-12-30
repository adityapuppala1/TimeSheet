/** Stands between the pages and the server, hands everything on as it is, and writes both ways down (wire.jsonl), the live connection too. */
import { appendFileSync } from "node:fs";
import { createServer, request as ask } from "node:http";

export function front({ port, to, file }) {
  let last = 0;
  const note = (line) => appendFileSync(file, `${JSON.stringify(line)}\n`);
  const server = createServer((request, response) => {
    const n = ++last;
    const head = { method: request.method, url: request.url };
    const asked = [];
    // Not squeezed, so that the search can read it.
    const headers = { ...request.headers };
    delete headers["accept-encoding"];
    const on = ask({ host: "127.0.0.1", port: to, path: request.url, method: request.method, headers }, (answer) => {
      const said = [];
      const done = () => {
        if (said.done) return;
        said.done = true;
        note({ n, side: "ANSWER", ...head, status: answer.statusCode, headers: answer.headers, body: Buffer.concat(said).toString("base64") });
      };
      response.writeHead(answer.statusCode, answer.headers);
      answer.on("data", (part) => said.push(part));
      answer.on("end", done);
      answer.on("close", done);
      answer.pipe(response);
    });
    request.on("data", (part) => asked.push(part));
    request.on("end", () => note({ n, side: "QUESTION", ...head, headers: request.headers, body: Buffer.concat(asked).toString("base64") }));
    on.on("error", () => response.destroy());
    response.on("close", () => on.destroy());
    request.pipe(on);
  });
  return new Promise((ready) => server.listen(port, "127.0.0.1", () => ready(() => { server.closeAllConnections(); server.close(); })));
}
