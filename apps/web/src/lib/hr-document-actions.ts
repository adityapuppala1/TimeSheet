/**
 * The one place that turns a document's `can` flags into buttons, for the card and the viewer alike. The web
 * only mirrors the server: no role is read here. A locked (restricted) row has no actions at all. An action
 * whose handler the screen does not give is left out.
 */
import { Download, FileUp, RefreshCw, RotateCcw, ShieldCheck, Trash2, Undo2, X, type LucideIcon } from "lucide-react";
import type { HrDocumentView } from "@timesheet/shared";
import { documentName } from "./hr-document-list";

type DocHandler = (doc: HrDocumentView) => void;

export interface HrDocumentHandlers {
  download?: DocHandler;
  verify?: DocHandler;
  reject?: DocHandler;
  newVersion?: DocHandler;
  requestReplace?: DocHandler;
  requestRemoval?: DocHandler;
  cancelRequest?: DocHandler;
  purge?: DocHandler;
  undelete?: DocHandler;
  delete?: DocHandler;
}

export interface HrDocumentAction {
  key: keyof HrDocumentHandlers;
  text: string;
  /** The accessible name on a card, where several documents have the same buttons. */
  label: string;
  icon: LucideIcon;
  destructive: boolean;
  disabled: boolean;
  run: () => void;
}

export interface HrDocumentActionContext {
  /** The documents module: write actions need it on (Download and Delete do not). */
  on: boolean;
  busy?: ReadonlySet<string>;
  handlers: HrDocumentHandlers;
}

const BUSY_PREFIX: Partial<Record<keyof HrDocumentHandlers, string>> = { download: "dl", verify: "vf", undelete: "ud", cancelRequest: "cr" };

export const busyKey = (key: keyof HrDocumentHandlers, id: string) => `${BUSY_PREFIX[key] ?? key}:${id}`;

interface Rule {
  key: keyof HrDocumentHandlers;
  show: boolean;
  text: string;
  label: string;
  icon: LucideIcon;
  destructive?: boolean;
}

function rules(doc: HrDocumentView, on: boolean): Rule[] {
  const { can } = doc;
  const name = documentName(doc);
  const rejected = doc.status === "REJECTED";
  const newCopy = rejected ? "Upload a new copy" : "New version";
  return [
    { key: "download", show: can.download, text: "Download", label: `Download ${name}`, icon: Download },
    { key: "verify", show: on && can.verify, text: "Verify", label: `Verify ${name}`, icon: ShieldCheck },
    { key: "reject", show: on && can.reject, text: "Don't accept", label: `Don't accept ${name}`, icon: X },
    { key: "newVersion", show: on && can.newVersion, text: newCopy, label: `${newCopy} of ${name}`, icon: FileUp },
    { key: "requestReplace", show: on && can.requestReplace, text: "Ask to replace", label: `Ask to replace ${name}`, icon: RefreshCw },
    { key: "requestRemoval", show: on && can.requestRemoval, text: "Ask to remove", label: `Ask to remove ${name}`, icon: Trash2 },
    { key: "cancelRequest", show: doc.changeRequest?.canCancel === true, text: "Cancel request", label: `Cancel request for ${name}`, icon: Undo2 },
    { key: "purge", show: on && can.requestPurge && !doc.purgePending, text: "Request purge", label: `Request deletion for good of ${name}`, icon: Trash2 },
    { key: "undelete", show: can.undelete, text: "Restore", label: `Restore ${name}`, icon: RotateCcw },
    { key: "delete", show: can.delete, text: "Delete", label: `Delete ${name}`, icon: Trash2, destructive: true }
  ];
}

export function documentActions(doc: HrDocumentView, { on, busy, handlers }: HrDocumentActionContext): HrDocumentAction[] {
  if (doc.locked) return [];
  return rules(doc, on).flatMap((rule) => {
    const handler = handlers[rule.key];
    if (!rule.show || !handler) return [];
    return [
      {
        key: rule.key,
        text: rule.text,
        label: rule.label,
        icon: rule.icon,
        destructive: rule.destructive === true,
        disabled: busy?.has(busyKey(rule.key, doc.id)) === true,
        run: () => handler(doc)
      }
    ];
  });
}

/** The one action a card shows beside View; every other sits in its "More actions" menu. */
export function mainAction(doc: HrDocumentView, actions: readonly HrDocumentAction[]): HrDocumentAction | undefined {
  const order: Array<keyof HrDocumentHandlers> = ["cancelRequest", ...(doc.status === "REJECTED" ? (["newVersion"] as const) : []), "verify", "requestReplace"];
  return order.map((key) => actions.find((a) => a.key === key)).find((a) => a !== undefined);
}
