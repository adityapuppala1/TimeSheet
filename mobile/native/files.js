/*
 * Runs in the pages of the chosen workspace only, before their own scripts. It gives files that a page has made itself (payslips, exports) to the app,
 * because a web view can't save them. It can do nothing else, and the page gets nothing from the app but "ok" or "no".
 *
 * The pages make a blob: address, press a link with "download" and take the address back at once, so the blob is remembered here as long as its address
 * lives. Reading it again through the address would be too late, and the workspace's content policy forbids it.
 *
 * Android: window.TimeSphereFiles, added by the app for this one origin (FileSaver.java). iPhone: webkit.messageHandlers.timesphereFiles.
 */
(function () {
  "use strict";
  const android = window.TimeSphereFiles;
  const iphone = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.timesphereFiles;
  if (window.top !== window || (!android && !iphone)) return;

  const PART = 384 * 1024;
  const blobs = new Map();

  let answer = null;
  const send = iphone
    ? (message) => iphone.postMessage(message).then((said) => said === "ok", () => false)
    : (message) =>
        new Promise((resolve) => {
          answer = resolve;
          android.postMessage(JSON.stringify(message));
        });

  const base64 = (part) =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(",")[1] || "");
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(part);
    });

  async function give(blob, name, view) {
    if (!(await send({ kind: "begin", name, type: blob.type, size: blob.size, view }))) return;
    try {
      for (let at = 0; at < blob.size; at += PART) {
        if (!(await send({ kind: "part", data: await base64(blob.slice(at, at + PART)) }))) return;
      }
    } catch {
      await send({ kind: "stop" });
      return;
    }
    await send({ kind: "end" });
  }
  // One after the other: the app takes one file at a time.
  let line = Promise.resolve();
  const queue = (blob, name, view) => {
    line = line.then(() => give(blob, name, view)).catch(() => undefined);
  };

  if (android) {
    android.onmessage = (event) => {
      const said = String(event.data);
      if (said.startsWith("view ")) {
        // The page put a PDF in a frame, which this web view can't draw.
        const blob = blobs.get(said.slice(5).split("#")[0]);
        if (blob) queue(blob, document.title ? document.title + ".pdf" : "document.pdf", true);
        return;
      }
      const waiting = answer;
      answer = null;
      if (waiting) waiting(said === "ok");
    };
    android.postMessage(JSON.stringify({ kind: "hello" }));
  }

  const make = URL.createObjectURL;
  URL.createObjectURL = function (source) {
    const url = make.call(URL, source);
    if (source instanceof Blob) blobs.set(url, source);
    return url;
  };
  const end = URL.revokeObjectURL;
  URL.revokeObjectURL = function (url) {
    blobs.delete(url);
    end.call(URL, url);
  };

  /** true: the link was one of ours and the file is on its way. */
  function take(link) {
    const blob = link.hasAttribute("download") && blobs.get(link.href);
    if (!blob) return false;
    queue(blob, link.download || "file", false);
    return true;
  }
  window.addEventListener(
    "click",
    (event) => {
      const link = event.composedPath().find((node) => node instanceof HTMLAnchorElement);
      if (link && take(link)) event.preventDefault();
    },
    true
  );
  // A link that is not in the page sends its click to nobody.
  const press = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () {
    if (this.isConnected || !take(this)) press.call(this);
  };
})();
