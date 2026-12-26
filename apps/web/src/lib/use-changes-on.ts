import { useQuery } from "@tanstack/react-query";
import { changeApi } from "../services/api";
import { useModuleAllowed } from "./module-access";

/** Whether change management is on for the workspace (plan and switch). Undefined until known. */
export function useChangesOn(): boolean | undefined {
  const allowed = useModuleAllowed("changes.requests");
  const settings = useQuery({ queryKey: ["changes", "settings"], queryFn: changeApi.settings.get, enabled: allowed, staleTime: 60_000, retry: false });
  return settings.data?.effective;
}
