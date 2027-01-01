/*
 * The start page: which workspace? It has no address rules of its own. The app checks what is typed (WorkspacePlugin), and this page says the answer in words.
 */
"use strict";
const el = (id) => document.getElementById(id);
const ask = (method, options = {}) => window.Capacitor.nativePromise("Workspace", method, options);

/** The web app's styles need this version of Chrome's engine. An iPhone has no such number: there the app asks for a new enough iOS. */
const OLDEST_CHROME = 111;

const host = (origin) => origin.replace(/^https?:\/\//, "");
const WORDS = {
  EMPTY: () => "Enter the address of your workspace.",
  INVALID: () => "This is not an address the app can open. Enter it as in your browser, for example hr.yourcompany.com.",
  NOT_PLAIN: () => "Addresses with special letters have to be copied from your browser, where they start with xn--.",
  NOT_HTTPS: () => "This address is not encrypted (http). The app opens only addresses with https.",
  NOT_FOUND: () => "This address was not found. Check the spelling and your connection.",
  NO_ANSWER: () => "There is no answer from this address. Check the spelling and your connection. Some workspaces open only in the company network.",
  NOT_SECURE: () => "Your phone does not trust the certificate of this address, so the app will not open it. Tell your administrator.",
  NOT_TIMESPHERE: () => "There is a website at this address, but no TimeSphere.",
  NOT_READY: () => "TimeSphere is not ready at this address. Try again in a few minutes.",
  SENT_ELSEWHERE: (data) => `This address sends visitors on to ${host(data.sentTo)}. If you know that address, enter it instead.`
};

let busy = false;
function work(on) {
  busy = on;
  el("go").setAttribute("aria-disabled", String(on));
  el("go-text").textContent = on ? "Checking the address" : "Continue";
  window.globe?.hurry(on);
  el("status").textContent = on ? "Checking the address" : "";
}

function complain(text) {
  el("problem").textContent = text;
  el("address").setAttribute("aria-invalid", String(text !== ""));
  if (text) el("address").focus();
}

const DAY = [
  [5, "night", "Good evening"],
  [9, "dawn", "Good morning"],
  [12, "day", "Good morning"],
  [17, "day", "Good afternoon"],
  [20, "dusk", "Good evening"],
  [24, "night", "Good evening"]
];
/** The sky over the globe is that of this phone's own clock. */
function welcome(hasSaved) {
  const [, sky, words] = DAY.find(([until]) => new Date().getHours() < until);
  document.body.dataset.sky = sky;
  el("slogan").textContent = hasSaved ? words : "One place for your working day";
}

/** The same workspace always has the same colour. */
const colourOf = (origin) => [...host(origin)].reduce((sum, letter) => (sum * 31 + letter.charCodeAt(0)) % 9973, 7) % 5;

function showForm(hasSaved) {
  el("saved").hidden = true;
  el("form").hidden = false;
  el("back").hidden = !hasSaved;
  el("inside").hidden = hasSaved;
  welcome(hasSaved);
  el("form-title").textContent = hasSaved ? "Add a workspace" : "Open your workspace";
}

function small(text, origin, act) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "small-action";
  button.textContent = text;
  button.setAttribute("aria-label", `${text}, ${host(origin)}`);
  button.addEventListener("click", act);
  return button;
}

/** `permissions`: what this workspace asked for and was told, {CAMERA: true, LOCATION: false}. An iPhone keeps that itself and gives none. */
function row(origin, permissions = {}) {
  const open = document.createElement("button");
  open.type = "button";
  open.className = "open";
  const mark = document.createElement("span");
  mark.className = `mark c${colourOf(origin)}`;
  mark.setAttribute("aria-hidden", "true");
  mark.textContent = host(origin).charAt(0).toUpperCase();
  open.append(mark, host(origin));
  open.addEventListener("click", () => ask("open", { origin }).catch(show));
  const item = document.createElement("li");
  item.append(open);
  if (Object.keys(permissions).length > 0) item.append(small("Permissions", origin, () => changePermissions(origin, permissions)));
  item.append(small("Remove", origin, () => askToForget(origin)));
  return item;
}

async function show() {
  const { workspaces, permissions = {}, version, build, builtAt, debug } = await ask("list");
  el("version").textContent = [`Version ${version}`, build && `build ${build}`, builtAt && `made ${new Date(builtAt).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}`, debug && "debug build"].filter(Boolean).join(", ");
  el("list").replaceChildren(...workspaces.map((origin) => row(origin, permissions[origin])));
  if (workspaces.length === 0) return showForm(false);
  el("form").hidden = true;
  el("inside").hidden = true;
  el("saved").hidden = false;
  welcome(true);
}

function changePermissions(origin, permissions) {
  const dialog = el("permissions");
  el("permissions-title").textContent = `What ${host(origin)} may use`;
  for (const name of ["CAMERA", "LOCATION"]) {
    el(name).parentElement.hidden = !(name in permissions);
    el(name).value = String(permissions[name]);
  }
  dialog.returnValue = "no";
  dialog.onclose = async () => {
    if (dialog.returnValue === "yes") {
      for (const permission of Object.keys(permissions)) {
        const chosen = el(permission).value;
        if (chosen === String(permissions[permission])) continue;
        await ask("permit", chosen === "ask" ? { origin, permission } : { origin, permission, allowed: chosen === "true" }).catch(() => undefined);
      }
    }
    await show();
    el("list").querySelector(`[aria-label="Permissions, ${CSS.escape(host(origin))}"]`)?.focus();
  };
  dialog.showModal();
}

function askToForget(origin) {
  const dialog = el("forget");
  el("forget-title").textContent = `Remove ${host(origin)}?`;
  dialog.returnValue = "no";
  dialog.onclose = async () => {
    if (dialog.returnValue !== "yes") return;
    await ask("remove", { origin }).catch(() => undefined);
    await show();
    el("status").textContent = `${host(origin)} was removed`;
    (el("saved").hidden ? el("address") : el("another")).focus();
  };
  dialog.showModal();
}

el("form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (busy) return;
  complain("");
  work(true);
  try {
    const { origin } = await ask("add", { address: el("address").value });
    // Otherwise the keyboard is there again when the person comes back to the list.
    el("address").blur();
    await ask("open", { origin });
    el("address").value = "";
  } catch (error) {
    complain((WORDS[error.code] ?? WORDS.NO_ANSWER)(error.data ?? {}));
  } finally {
    work(false);
  }
});
el("another").addEventListener("click", () => {
  complain("");
  showForm(true);
  el("address").focus();
});
el("privacy-open").addEventListener("click", () => el("privacy").showModal());
el("back").addEventListener("click", () => {
  el("address").value = "";
  show();
});
// Back from a workspace. Not while somebody is typing an address.
window.addEventListener("timesphere:shown", () => {
  if (!busy && el("address").value === "") show();
});

const chrome = /Chrome\/(\d+)/.exec(navigator.userAgent);
el("old").hidden = !chrome || Number(chrome[1]) >= OLDEST_CHROME;
show();
