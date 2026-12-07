import { useQuery } from "@tanstack/react-query";
import { askAiApi } from "../services/api";

/** The per-workspace OpenUI flag, from the same cached capabilities query Ask AI uses. */
export function useOpenUiEnabled(): boolean {
  const capabilities = useQuery({ queryKey: ["ask-ai", "capabilities"], queryFn: () => askAiApi.capabilities() });
  return capabilities.data?.openUiEnabled === true;
}
