/** A text as HR wrote it: line breaks, web addresses, mentions as quiet name chips and hashtags that filter. Never HTML. */
import { Fragment } from "react";
import { Link } from "react-router";
import { HR_FORMER_USER, hrTextPieces, type HrMentionedPerson, type HrTextPiece } from "@timesheet/shared";

export interface Rich {
  people: readonly HrMentionedPerson[];
  /** Left out: hashtags are not links, as in a preview. */
  tagHref?: (tag: string) => string;
}

const ADDRESS = /(https?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]])/gi;
export function Addresses({ text }: Readonly<{ text: string }>) {
  return (
    <>
      {text.split(ADDRESS).map((part, i) =>
        /^https?:\/\//i.test(part) ? (
          <a key={i} href={part} target="_blank" rel="noopener noreferrer" className="focus-ring rounded break-all font-medium text-primary underline underline-offset-2">{part}</a>
        ) : (
          part
        )
      )}
    </>
  );
}

function Piece({ piece, rich }: Readonly<{ piece: HrTextPiece; rich: Rich }>) {
  if (piece.kind === "TEXT") return <Addresses text={piece.text} />;
  if (piece.kind === "TAG") {
    return rich.tagHref ? (
      <Link to={rich.tagHref(piece.tag)} className="focus-ring rounded font-semibold text-primary underline decoration-primary/40 underline-offset-4 hover:decoration-primary">{piece.text}</Link>
    ) : (
      <span className="font-semibold text-primary">{piece.text}</span>
    );
  }
  const person = rich.people.find((p) => p.id === piece.userId);
  if (!person || person.left) return <span className="text-muted-foreground">{HR_FORMER_USER}</span>;
  return <span className="inline-block max-w-full rounded-md bg-primary/10 px-1.5 align-bottom font-medium text-foreground">{`@${person.name}`}</span>;
}

export function RichPieces({ text, rich }: Readonly<{ text: string; rich?: Rich }>) {
  if (!rich) return <Addresses text={text} />;
  return (
    <>
      {hrTextPieces(text).map((piece, i) => (
        <Fragment key={i}>
          <Piece piece={piece} rich={rich} />
        </Fragment>
      ))}
    </>
  );
}
