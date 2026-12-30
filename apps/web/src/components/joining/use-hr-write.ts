/**
 * One write of a phase 5 screen: clears the old error first, keeps what was typed, shows the server's words, and says
 * when somebody else changed the thing first, so the screen can offer "Load the latest".
 */
import { useMutation } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { serverMessage } from "../../lib/payroll";

export const errorCode = (error: unknown): string => (error as { response?: { data?: { code?: string } } } | null)?.response?.data?.code ?? "";
export const errorStatus = (error: unknown): number | undefined => (error as { response?: { status?: number } } | null)?.response?.status;

export function useHrWrite<T = unknown>(fallback = "That did not go through. Try again.") {
  const [problem, setProblem] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [code, setCode] = useState("");
  /** At once, before the next draw: a double click sends one request, not a second one that is refused because the first went through. */
  const running = useRef(false);
  const mutation = useMutation({
    mutationFn: async (work: () => Promise<T>) => {
      try {
        return await work();
      } finally {
        running.current = false;
      }
    }
  });
  const clear = () => {
    setProblem(null);
    setConflict(false);
    setCode("");
  };
  const run = (work: () => Promise<T>, done?: (result: T) => void) => {
    if (running.current) return;
    running.current = true;
    clear();
    mutation.mutate(work, {
      // The result and nothing more: mutate() hands over its own arguments too, and a state setter would take them for an updater.
      onSuccess: (result) => done?.(result),
      onError: (error: unknown) => {
        setProblem(serverMessage(error, fallback));
        setConflict(errorCode(error).endsWith("_CHANGED"));
        setCode(errorCode(error));
      }
    });
  };
  /** `code`: of the last refusal, for a screen that asks something because of it. */
  return { run, pending: mutation.isPending, problem, conflict, code, setProblem, clear };
}
