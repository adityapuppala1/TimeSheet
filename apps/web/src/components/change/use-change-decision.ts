/** Recording a decision on a change, with the words that go into the decision email. */
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { changeApi } from "../../services/api";
import { toast } from "../ui/toaster";

export function useChangeDecision(changeId: string, onDecided: () => void) {
  // Kept with the change it was typed on: the page stays when the address moves to another change.
  const [held, setHeld] = useState({ id: changeId, text: "" });
  const comments = held.id === changeId ? held.text : "";
  const setComments = (text: string) => setHeld({ id: changeId, text });
  const decide = useMutation({
    mutationFn: (approved: boolean) => changeApi.decide(changeId, approved ? "APPROVED" : "REJECTED", comments || undefined),
    onSuccess: () => {
      toast.success("Decision recorded");
      setComments("");
      onDecided();
    },
    onError: (err: any) => toast.error("Could not record that", { description: err?.response?.data?.message ?? "Try again." })
  });
  return { comments, setComments, decide };
}
