/**
 * Where a generated button's press goes. Buttons only NAME an action; the host (Ask AI) decides
 * what that means. No component in the catalogue calls the API, which is the property that makes
 * model-written layouts safe to render.
 */
import { createContext, useContext, useMemo, useRef, type ReactNode } from "react";

export interface OpenUiActionEvent {
  action: string;
  target?: string;
  /** Current values of every FormField in the same message, by field name. */
  values: Record<string, string>;
}

interface Ctx {
  emit: (event: Omit<OpenUiActionEvent, "values">) => void;
  setValue: (name: string, value: string) => void;
}

const ActionCtx = createContext<Ctx>({ emit: () => undefined, setValue: () => undefined });

export function OpenUiActionProvider({ onAction, children }: { onAction?: (event: OpenUiActionEvent) => void; children: ReactNode }) {
  const values = useRef<Record<string, string>>({});
  const handler = useRef(onAction);
  handler.current = onAction;
  const ctx = useMemo<Ctx>(
    () => ({
      emit: (event) => handler.current?.({ ...event, values: { ...values.current } }),
      setValue: (name, value) => {
        values.current[name] = value;
      }
    }),
    []
  );
  return <ActionCtx.Provider value={ctx}>{children}</ActionCtx.Provider>;
}

export const useOpenUiActions = () => useContext(ActionCtx);
