/** WHAT: the picture of a group, for its owners: choose one, see what became of it, go back to the initials. It is put up by the server once it passed the check, so this can be closed meanwhile. */
import { useQuery } from "@tanstack/react-query";
import { ImageUp, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { BUDDY_FILE_PROBLEM_WORDS, type BuddyChatView, type BuddyUpload } from "@timesheet/shared";
import { took } from "../../../lib/buddy/engine";
import { sayError } from "../../../lib/buddy/errors";
import { PICTURE_ACCEPT, uploadGroupPicture } from "../../../lib/buddy/group-pictures";
import { useBuddy } from "../../../lib/buddy/store";
import { runInBackground } from "../../../lib/run-in-background";
import { buddyChatApi } from "../../../services/buddy-chat-api";
import { Button } from "../../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../../ui/dialog";
import { ChatAvatar } from "../parts";
import { useWork } from "./use-work";

/** While it is checked. The new picture itself comes with the group. */
const ASK_EVERY_MS = 3000;

function checkWords(upload: BuddyUpload | null | undefined): { words: string; bad: boolean } | null {
  if (upload?.state === "REFUSED") return { words: BUDDY_FILE_PROBLEM_WORDS[upload.problem ?? "NOT_CHECKED"], bad: true };
  if (upload?.state !== "WAITING" && upload?.state !== "CLEAN") return null;
  return { words: upload.scannerAway ? "The check takes longer than usual. The picture is shown as soon as it is done. You can close this." : "Checking the picture. It is shown as soon as that is done.", bad: false };
}

export function GroupPicture({ view, onClose }: Readonly<{ view: BuddyChatView; onClose: () => void }>) {
  const files = useBuddy((s) => Boolean(s.status?.can.sendFiles));
  const maxFileMb = useBuddy((s) => s.status?.limits?.maxFileMb ?? 0);
  const input = useRef<HTMLInputElement>(null);
  const [sent, setSent] = useState<number | null>(null);
  const [problem, setProblem] = useState("");
  /** A refusal goes away with the next action. The server goes on telling it, so it is known by its upload. */
  const [settled, setSettled] = useState<string | null>(null);
  const { busy, run } = useWork();
  const going = useRef<AbortController | null>(null);
  useEffect(() => () => going.current?.abort(), []);
  const waiting = useQuery({ queryKey: ["buddy", "group-picture", view.id], queryFn: () => buddyChatApi.pictureWaiting(view.id), refetchInterval: (query) => (["WAITING", "CLEAN"].includes(query.state.data?.upload?.state ?? "") ? ASK_EVERY_MS : false), gcTime: 0 });

  // It was put up, or a later choice of another owner took its place: the group shows it also when the live connection is away.
  const checking = waiting.data?.upload?.state === "WAITING";
  const was = useRef(false);
  useEffect(() => {
    if (was.current && waiting.data?.upload === null) runInBackground(buddyChatApi.chat(view.id).then(took).catch(() => undefined));
    was.current = checking;
  }, [checking, waiting.data, view.id]);

  const choose = (file: File) => {
    const abort = new AbortController();
    going.current = abort;
    setProblem("");
    setSent(0);
    runInBackground(
      uploadGroupPicture(view.id, file, maxFileMb, setSent, abort.signal)
        .then(() => waiting.refetch())
        .catch((error: unknown) => {
          if (abort.signal.aborted) return;
          setProblem("response" in (error as object) || (error as { isAxiosError?: boolean }).isAxiosError ? sayError(error, "The picture was not uploaded.") : (error as Error).message);
        })
        .finally(() => setSent(null))
    );
  };
  const remove = () => {
    setProblem("");
    setSettled(waiting.data?.upload?.state === "REFUSED" ? waiting.data.upload.id : null);
    run(async () => took(await buddyChatApi.removePicture(view.id)));
  };
  const last = waiting.data?.upload;
  const check = last?.state === "REFUSED" && last.id === settled ? null : checkWords(last);
  const uploading = sent !== null;
  const said = uploading ? `Uploading: ${Math.round(sent * 100)} %` : (check?.bad === false && check.words) || "";
  const wrong = uploading ? "" : problem || (check?.bad && check.words) || "";
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Group picture</DialogTitle>
          <DialogDescription>Everyone in the group sees it. The middle of the picture is shown as a square.</DialogDescription>
        </DialogHeader>
        <div className="grid justify-items-center gap-3">
          <ChatAvatar chat={view} large className="h-28 w-28 text-3xl" />
          <p role="status" className="min-h-[20px] text-center text-sm text-muted-foreground">{said}</p>
          {wrong && <p role="alert" className="text-center text-sm text-destructive-ink">{wrong}</p>}
          <div className="flex flex-wrap justify-center gap-2">
            {files && (
              <Button className="h-[44px]" disabled={uploading || busy} onClick={() => input.current?.click()}>
                <ImageUp aria-hidden="true" /> {view.pictureId ? "Choose another" : "Choose a picture"}
              </Button>
            )}
            {view.pictureId && (
              <Button variant="outline" className="h-[44px]" disabled={uploading || busy} onClick={remove}>
                <Trash2 aria-hidden="true" /> Remove picture
              </Button>
            )}
          </div>
          <input
            ref={input}
            type="file"
            accept={PICTURE_ACCEPT}
            className="hidden"
            aria-label="Choose a picture"
            tabIndex={-1}
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file) choose(file);
            }}
          />
          <p className="text-center text-xs text-muted-foreground">JPEG, PNG, WebP or GIF. Where and when it was taken is removed.</p>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>Close</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
