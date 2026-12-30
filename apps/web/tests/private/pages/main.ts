/** A page that uses the product's files as the app will: nothing of Private chat is loaded before somebody asks for it. */
import type { Settings } from "./chat";

async function openChat(settings: Settings) {
  const { TestChat } = await import("./chat");
  const chat = await TestChat.open(settings);
  document.querySelector("output")!.textContent = "Private chat is open";
  return chat;
}
document.querySelector("button")!.onclick = () => void openChat({ workspace: "w1", me: "u1", device: "PRESSED" });
Object.assign(window, { openChat });
