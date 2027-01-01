/**
 * WHAT: the phones that can sign somebody in with a finger or a face: see them, remove them, and in the phone app add this one.
 * WHO renders this: pages/Profile.tsx. In a browser, for somebody without such a phone, there is no such row at all (useDeviceKeys).
 */
import type { DeviceKeysView, DeviceKeyView } from "@timesheet/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Smartphone, Trash2 } from "lucide-react";
import { useState, type FormEvent } from "react";
import { addThisPhone, DEVICE_KEYS_QUERY, deviceKeyProblem, fingerOrFace, needsCodeNow, PHONE_KEY_QUERY, removePhone, hasRoom } from "../../lib/device-key";
import { formatDate } from "../../lib/format";
import { hasPhoneKeys, phoneKey, type PhoneKeyState } from "../../lib/phone-key";
import { runInBackground } from "../../lib/run-in-background";
import { useSendOnce } from "../../lib/use-send-once";
import { deviceKeysApi } from "../../services/device-keys-api";
import { useAuthStore } from "../../store/auth";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { toast } from "../ui/toaster";

export function useDeviceKeys() {
  const list = useQuery({ queryKey: DEVICE_KEYS_QUERY, queryFn: () => deviceKeysApi.list(), retry: false });
  const here = useQuery({ queryKey: PHONE_KEY_QUERY, queryFn: phoneKey.state, retry: false });
  return { list: list.data, here: here.data, show: Boolean(list.data) && (hasPhoneKeys() || (list.data?.keys.length ?? 0) > 0) };
}

const isHere = (here: PhoneKeyState | undefined, id: string) => Boolean(here?.keys.some((key) => key.keyId === id));

function stateOf(item: DeviceKeyView): string {
  if (!item.works) return "Stopped, because the way you sign in has changed. Remove it, then add the phone again.";
  return item.lastUsedAt ? `Last used ${formatDate(item.lastUsedAt)}` : `Added ${formatDate(item.addedAt)}, not used yet`;
}

function Phone({ item, isHere, onRemove, busy }: Readonly<{ item: DeviceKeyView; isHere: boolean; onRemove: () => void; busy: boolean }>) {
  return (
    <li className="flex items-center gap-3 rounded-lg border border-border p-3">
      <Smartphone aria-hidden="true" className="size-5 shrink-0 text-muted-foreground" />
      <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-center gap-2 font-semibold">
          {item.name}
          {isHere && <Badge variant="muted">This phone</Badge>}
        </p>
        <p className="text-sm text-muted-foreground">
          {stateOf(item)}
        </p>
      </div>
      <Button type="button" variant="ghost" size="icon" className="size-11" onClick={onRemove} disabled={busy} aria-label={`Remove ${item.name}`}>
        <Trash2 />
      </Button>
    </li>
  );
}

function AddThisPhone({ needsCode }: Readonly<{ needsCode: boolean }>) {
  const user = useAuthStore((s) => s.user);
  const queryClient = useQueryClient();
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const add = useMutation({
    mutationFn: () => addThisPhone({ password, code: code.trim() || undefined, person: { id: user?.id ?? "", name: user?.name ?? "", email: user?.email ?? "" } }),
    onSuccess: () => toast.success(`You can sign in with ${fingerOrFace()} now`),
    // The code is good once, also when the phone's question was closed.
    onSettled: () => {
      setCode("");
      runInBackground(queryClient.invalidateQueries({ queryKey: DEVICE_KEYS_QUERY }));
      runInBackground(queryClient.invalidateQueries({ queryKey: PHONE_KEY_QUERY }));
    }
  });
  const send = useSendOnce(add.mutateAsync);
  const problem = add.isError ? deviceKeyProblem(add.error) : null;
  const asksCode = needsCode || needsCodeNow(add.error);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    send(undefined);
  };
  return (
    <form className="grid gap-3" onSubmit={submit}>
      <p className="text-sm text-muted-foreground">Enter your password once. Then your phone asks for your {fingerOrFace()}.</p>
      <div className="grid gap-1.5">
        <Label htmlFor="device-key-password">Password</Label>
        <Input id="device-key-password" type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} />
      </div>
      {asksCode && (
        <div className="grid gap-1.5">
          <Label htmlFor="device-key-code">Code from your authenticator app</Label>
          <Input id="device-key-code" inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(event) => setCode(event.target.value)} />
        </div>
      )}
      {problem && <p role="alert" className="text-sm font-medium text-destructive-ink">{problem}</p>}
      <Button type="submit" disabled={add.isPending || !password || (asksCode && code.trim().length < 6)} aria-busy={add.isPending}>
        {add.isPending ? "Waiting for your phone…" : "Switch it on for this phone"}
      </Button>
    </form>
  );
}

function Adding({ list, here }: Readonly<{ list: DeviceKeysView; here: PhoneKeyState | undefined }>) {
  const person = useAuthStore((s) => s.user?.id ?? "");
  if (!hasPhoneKeys() || !here || list.keys.some((key) => key.works && isHere(here, key.id))) return null;
  if (list.cantAdd) return <p className="text-sm text-muted-foreground">{list.cantAdd.message}</p>;
  if (here.available === "none-enrolled") return <p className="text-sm text-muted-foreground">Set up a fingerprint or face in your phone's settings first, then come back.</p>;
  if (here.available === "no") return <p className="text-sm text-muted-foreground">This phone has no fingerprint or face check that is strong enough for signing in.</p>;
  if (here.many && !hasRoom(here, person)) return <p className="text-sm text-muted-foreground">This phone already has five accounts. Sign out and take one off under Edit on the sign-in page, then come back.</p>;
  return <AddThisPhone needsCode={list.needsCode} />;
}

export function DeviceKeysPanel() {
  const { list, here } = useDeviceKeys();
  const queryClient = useQueryClient();
  const remove = useMutation({
    mutationFn: removePhone,
    onSuccess: () => toast.success("That phone can't sign you in any more"),
    onError: (error) => toast.error(deviceKeyProblem(error) ?? "Could not remove it. Try again."),
    onSettled: () => {
      runInBackground(queryClient.invalidateQueries({ queryKey: DEVICE_KEYS_QUERY }));
      runInBackground(queryClient.invalidateQueries({ queryKey: PHONE_KEY_QUERY }));
    }
  });
  const send = useSendOnce(remove.mutateAsync);
  if (!list) return null;
  return (
    <div className="grid gap-4">
      {list.keys.length > 0 && (
        <ul className="grid gap-2" aria-label="Phones that can sign you in">
          {list.keys.map((key) => (
            <Phone key={key.id} item={key} isHere={isHere(here, key.id)} busy={remove.isPending} onRemove={() => send(key.id)} />
          ))}
        </ul>
      )}
      <Adding list={list} here={here} />
      {list.keys.length > 0 && <p className="text-sm text-muted-foreground">Lost a phone? Remove it here, and sign it out under Signed-in devices as well.</p>}
    </div>
  );
}
