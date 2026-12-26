/** Renders its children only while the active role still has the module, so a lost one asks the server for nothing. */
import type { ReactNode } from "react";
import { useModuleAllowed } from "../../lib/module-access";

export function IfModule({ module, children }: Readonly<{ module: string; children: ReactNode }>) {
  return useModuleAllowed(module) ? children : null;
}
