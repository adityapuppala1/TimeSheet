/**
 * WHAT: video and sound that play while they load, so any point can be jumped to. The server gives this browser a short cookie for the
 * one file (POST .../play); when the player reports an error, it asks again and goes on at the same second. Where a file can't be
 * played that way (a report), it is loaded whole.
 */
import { Play } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type SyntheticEvent } from "react";
import type { BuddyFileView } from "@timesheet/shared";
import { sayError } from "../../../lib/buddy/errors";
import { sizeText } from "../../../lib/buddy/files";
import { readBlobRefusal } from "../../../lib/download";
import { runInBackground } from "../../../lib/run-in-background";
import { Button } from "../../ui/button";
import { saveFile, type FileSource } from "./source";

/** After an error: once more with a new address, and again only after it has played for a while. */
const NEW_AFTER_SECONDS = 5;

function usePlaying(file: BuddyFileView, source: FileSource) {
  const [url, setUrl] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const at = useRef(0);
  const triedAt = useRef<number | null>(null);
  const blob = useRef<string | null>(null);
  const alive = useRef(true);
  const turn = useRef(0);
  const open = useCallback(async () => {
    setProblem(null);
    try {
      let next: string;
      if (source.play) {
        const address = (await source.play(file.id)).url;
        // Asked again, it is the same address: the number makes the player load it anew.
        turn.current += 1;
        next = turn.current > 1 ? `${address}?n=${turn.current}` : address;
      } else {
        next = URL.createObjectURL(await source.content(file.id));
        blob.current = next;
      }
      if (alive.current) setUrl(next);
      else if (blob.current) URL.revokeObjectURL(blob.current);
    } catch (error) {
      const refusal = await readBlobRefusal(error);
      if (alive.current) setProblem(sayError(refusal, "This file could not be played."));
    }
  }, [file.id, source]);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      if (blob.current) URL.revokeObjectURL(blob.current);
    };
  }, []);
  const events = {
    onTimeUpdate: (e: SyntheticEvent<HTMLMediaElement>) => {
      at.current = e.currentTarget.currentTime || at.current;
    },
    onLoadedMetadata: (e: SyntheticEvent<HTMLMediaElement>) => {
      if (at.current) e.currentTarget.currentTime = at.current;
    },
    onError: () => {
      if (source.play && (triedAt.current === null || at.current - triedAt.current > NEW_AFTER_SECONDS)) {
        triedAt.current = at.current;
        runInBackground(open());
      } else {
        setUrl(null);
        setProblem("This browser can't play this file. Download it to open it.");
      }
    }
  };
  return { url, problem, open, events };
}

function Refused({ file, source, problem, retry }: Readonly<{ file: BuddyFileView; source: FileSource; problem: string; retry: () => unknown }>) {
  return (
    <div role="alert" className="grid justify-items-start gap-2 text-sm">
      <p>{problem}</p>
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" onClick={retry}>Try again</Button>
        <Button variant="secondary" onClick={() => runInBackground(saveFile(source, file))}>Download</Button>
      </div>
    </div>
  );
}

export function VideoPlayer({ file, source }: Readonly<{ file: BuddyFileView; source: FileSource }>) {
  const { url, problem, open, events } = usePlaying(file, source);
  useEffect(() => {
    runInBackground(open());
  }, [open]);
  if (problem) return <Refused file={file} source={source} problem={problem} retry={open} />;
  if (!url) return <p role="status">Loading the video…</p>;
  return <video src={url} controls autoPlay playsInline aria-label={file.name} className="max-h-full min-h-0 w-full max-w-[1000px]" {...events} />;
}

export function AudioPlayer({ file, source }: Readonly<{ file: BuddyFileView; source: FileSource }>) {
  const { url, problem, open, events } = usePlaying(file, source);
  const [asked, setAsked] = useState(false);
  const start = () => {
    setAsked(true);
    runInBackground(open());
  };
  let body = (
    <Button variant="outline" className="min-h-[44px] justify-self-start" disabled={asked} onClick={start}>
      <Play aria-hidden="true" /> {asked ? "Loading…" : "Play"}
    </Button>
  );
  if (url) body = <audio src={url} controls autoPlay aria-label={file.name} className="h-[44px] w-full dark:[color-scheme:dark]" {...events} />;
  if (problem) body = <Refused file={file} source={source} problem={problem} retry={open} />;
  return (
    <div className="grid w-[min(300px,62vw)] min-w-0 gap-1.5">
      <div className="min-w-0">
        <p className="truncate text-sm font-semibold" title={file.name}>{file.name}</p>
        <p className="text-xs text-muted-foreground">Sound, {sizeText(file.bytes)}</p>
      </div>
      {body}
    </div>
  );
}
