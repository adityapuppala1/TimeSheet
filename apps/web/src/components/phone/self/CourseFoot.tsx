/** The next thing to do in a course, under the thumb. A course taken again keeps the way to the next lesson beside it. */
import { Button } from "../../ui/button";
import { PhoneFoot } from "../kit";
import "./self.css";

interface Props {
  start?: { words: string; run: () => void; busy: boolean };
  /** To the lesson after the open one. */
  after?: () => void;
  offered?: { words: string; run: () => void };
}

export function CourseFoot({ start, after, offered }: Readonly<Props>) {
  const next = after ? { words: "Next lesson", run: after } : offered;
  if (!start && !next) return null;
  return (
    <PhoneFoot>
      {next && <Button variant={start ? "outline" : "default"} className="self-wide" onClick={next.run}>{next.words}</Button>}
      {start && <Button className="self-wide" disabled={start.busy} onClick={start.run}>{start.words}</Button>}
    </PhoneFoot>
  );
}
