/** WHAT: the message box in the phone design: "more", the words, send. The tools are one tap away, above. */
import { Plus, X } from "lucide-react";
import { useState, type ReactNode } from "react";
import { IconButton } from "../../buddy/parts";
import "./chat.css";

export function PhoneComposerRow({ words, tools, counter, send }: Readonly<{ words: ReactNode; tools: ReactNode; counter: ReactNode; send: ReactNode }>) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <div className="pchat-tools" role="group" aria-label="Add to the message" hidden={!open}>
        {tools}
      </div>
      {counter}
      <div className="pchat-composer">
        <IconButton icon={open ? X : Plus} label={open ? "Close the tools" : "More to add"} aria-expanded={open} onClick={() => setOpen(!open)} />
        <div>{words}</div>
        {send}
      </div>
    </>
  );
}
