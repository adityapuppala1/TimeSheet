/**
 * One press, one request. A button that is disabled while something is sent is drawn so only a moment later, and the second press of a double click can come before that. Used with
 * a mutation's `mutateAsync`: a press before its answer does nothing. The next one is possible once the mutation's own `onSuccess` or `onError` is over.
 * It waits for the request itself and not for a callback of `mutate`: those never come after a `reset()`, and then the button would stay dead.
 */
import { useCallback, useRef } from "react";

export function useSendOnce<V>(mutateAsync: (variables: V) => Promise<unknown>): (variables: V) => void {
  const sending = useRef(false);
  return useCallback(
    (variables: V) => {
      if (sending.current) return;
      sending.current = true;
      const over = () => {
        sending.current = false;
      };
      // A failure is shown by the mutation's own `onError` or its `error`.
      mutateAsync(variables).then(over, over);
    },
    [mutateAsync]
  );
}
