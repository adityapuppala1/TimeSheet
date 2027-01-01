/** WHAT: the two moments of the phone's key on the sign-in page: signing in with it, and the offer to make one. Part of lib/use-sign-in.ts. */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { isMaintenanceLockoutError, type LoginResponse } from "../services/api";
import { addThisPhone, declineOffer, deviceKeyProblem, mayOffer, PHONE_KEY_QUERY, signInWithPhone } from "./device-key";
import { phoneKey, type PhoneKeyEntry } from "./phone-key";
import { runInBackground } from "./run-in-background";
import { useSendOnce } from "./use-send-once";

export function usePhoneKeySignIn({ allowed, rememberMe, onSuccess }: { allowed: boolean; rememberMe: () => boolean; onSuccess: (data: LoginResponse) => void }) {
  const queryClient = useQueryClient();
  const here = useQuery({ queryKey: PHONE_KEY_QUERY, queryFn: phoneKey.state, retry: false });
  const keys = allowed ? (here.data?.keys ?? []) : [];
  const reload = () => runInBackground(queryClient.invalidateQueries({ queryKey: PHONE_KEY_QUERY }));
  const signIn = useMutation({
    mutationFn: (key: PhoneKeyEntry) => signInWithPhone(key, rememberMe()),
    onSuccess,
    // The key may be gone now, and its card with it. The words stay.
    onError: reload
  });
  const send = useSendOnce(signIn.mutateAsync);
  const failed = signIn.isError && !isMaintenanceLockoutError(signIn.error);
  return {
    /** The accounts that can sign in on this phone, the last one used first. */
    keys,
    /** The one the phone is asking about now. */
    pending: signIn.isPending ? signIn.variables.keyId : null,
    problem: failed ? deviceKeyProblem(signIn.error) : null,
    signIn: (key: PhoneKeyEntry) => send(key),
    /** Off this phone only: the account's profile still lists the phone until it is removed there. */
    forget: (key: PhoneKeyEntry) => runInBackground(phoneKey.forget(key.keyId).finally(reload))
  };
}

/** The password stays in memory until the answer, and is needed once more to switch it on. */
interface Asked {
  password: string;
  data: LoginResponse;
}

export function usePhoneKeyOffer(goOn: (data: LoginResponse) => void) {
  const [asked, setAsked] = useState<Asked | null>(null);
  const over = (data: LoginResponse) => {
    setAsked(null);
    goOn(data);
  };
  const add = useMutation({
    mutationFn: ({ password, data }: Asked) => addThisPhone({ password, person: data.user, token: data.accessToken }),
    onSuccess: (_, { data }) => over(data)
  });
  const send = useSendOnce(add.mutateAsync);
  return {
    /** Somebody signed in with a password: asks, or goes on at once. */
    ask: async (password: string, data: LoginResponse) => {
      if (!(await mayOffer(data.user.id, data.accessToken))) return goOn(data);
      // The keyboard goes, or it covers half of the question.
      (document.activeElement as HTMLElement | null)?.blur();
      setAsked({ password, data });
    },
    view: {
      open: asked !== null,
      pending: add.isPending,
      problem: add.isError ? deviceKeyProblem(add.error) : null,
      accept: () => asked && send(asked),
      decline: () => {
        if (!asked) return;
        declineOffer(asked.data.user.id);
        over(asked.data);
      }
    }
  };
}
