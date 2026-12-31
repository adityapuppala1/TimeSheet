/**
 * WHAT: the frame and the fields of the pages before sign-in and of the two screens that hold a session (docs/superpowers/plans/2026-12-31-phone-design.md).
 * WHEN: only in the phone branch of those pages. Colours come from looks.css and phone-kit.css.
 */
import { AlertCircle, ChevronLeft, Eye, EyeOff, Lock, type LucideIcon } from "lucide-react";
import { forwardRef, useEffect, useRef, useState, type InputHTMLAttributes, type ReactNode } from "react";
import { Link } from "react-router";
import { cn } from "../../../lib/utils";
import { Note } from "../kit";
import "./signin.css";

interface PageProps {
  /** Where the arrow at the top leads, or what it does. */
  back?: string | (() => void);
  backLabel?: string;
  /** Beside the arrow. The page's heading is `title`. */
  bar?: string;
  icon?: LucideIcon;
  tone?: "main" | "good" | "warn";
  title: string;
  text?: ReactNode;
  /** An answer in the place of a form: its heading takes the focus, so that it is read out. */
  answer?: boolean;
  children?: ReactNode;
}

export function SignInPage({ back, backLabel = "Back to sign in", bar, icon: Icon, tone = "main", title, text, answer = false, children }: Readonly<PageProps>) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (answer) heading.current?.focus();
  }, [answer, title]);
  return (
    <div className="signin-page">
      <div className="signin-bar">
        {typeof back === "string" && <Link to={back} aria-label={backLabel} className="focus-ring"><ChevronLeft aria-hidden="true" /></Link>}
        {typeof back === "function" && <button type="button" onClick={back} aria-label={backLabel} className="focus-ring"><ChevronLeft aria-hidden="true" /></button>}
        {bar && <span>{bar}</span>}
      </div>
      <main className="signin-body" data-answer={answer || undefined}>
        {Icon && <span className="signin-mark" data-tone={tone}><Icon aria-hidden="true" /></span>}
        <h1 ref={heading} tabIndex={answer ? -1 : undefined}>{title}</h1>
        {text && <p className="signin-text">{text}</p>}
        {children}
      </main>
    </div>
  );
}

/** What went wrong. It is read out when it appears, and stays until the next try. */
export function Problem({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <div role="alert">
      <Note tone="bad" icon={AlertCircle}>{children}</Note>
    </div>
  );
}

type FieldProps = InputHTMLAttributes<HTMLInputElement>;

export const IconInput = forwardRef<HTMLInputElement, FieldProps & { icon: LucideIcon; end?: ReactNode }>(function IconInput({ icon: Icon, end, className, ...props }, ref) {
  return (
    <span className="signin-field">
      <Icon aria-hidden="true" />
      <input ref={ref} className={cn("focus-ring", className)} data-end={end ? "" : undefined} {...props} />
      {end}
    </span>
  );
});

/** With a button that shows what was typed, and a word when Caps Lock is on. */
export const PasswordInput = forwardRef<HTMLInputElement, Omit<FieldProps, "type">>(function PasswordInput({ onKeyUp, onBlur, ...props }, ref) {
  const [shown, setShown] = useState(false);
  const [caps, setCaps] = useState(false);
  return (
    <>
      <IconInput
        ref={ref}
        icon={Lock}
        {...props}
        type={shown ? "text" : "password"}
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        onKeyUp={(event) => {
          // A phone's own keyboard may send a key without this answer.
          setCaps(event.getModifierState?.("CapsLock") ?? false);
          onKeyUp?.(event);
        }}
        onBlur={(event) => {
          setCaps(false);
          onBlur?.(event);
        }}
        end={
          <button type="button" onClick={() => setShown((on) => !on)} aria-label={shown ? "Hide password" : "Show password"} className="focus-ring">
            {shown ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
          </button>
        }
      />
      {caps && (
        <span role="status" className="signin-caps">
          <AlertCircle aria-hidden="true" />
          Caps Lock is on
        </span>
      )}
    </>
  );
});

const PLACES = [0, 1, 2, 3, 4, 5];
/** What of a pasted or typed text is a code: "123 456" and "123-456" are one too. */
export const codeOf = (text: string): string => text.replace(/\D/g, "").slice(0, 6);
/**
 * What stands in the field after typing or pasting at its end. A code that was refused is replaced by the first new digit, and any full code by
 * another pasted one; one key too many after a full code changes nothing.
 */
export function nextCode(before: string, text: string, refused: boolean): string {
  const digits = text.replace(/\D/g, "");
  const added = before.length === 6 && digits.startsWith(before) ? digits.slice(6) : "";
  return codeOf(added && (refused || added.length >= 6) ? added : digits);
}

/**
 * Six boxes with one real field over them, so the phone's own keyboard, filling in from a message, pasting, and screen readers work as with
 * any field. Its own letters are not drawn; the boxes are, and are hidden from screen readers.
 */
export function CodeInput({ value, onChange, ...props }: Readonly<Omit<FieldProps, "value" | "onChange" | "type"> & { value: string; onChange: (value: string) => void }>) {
  return (
    <span className="signin-code">
      <input
        {...props}
        type="text"
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern="[0-9]*"
        value={value}
        onChange={(event) => onChange(nextCode(value, event.target.value, Boolean(props["aria-invalid"])))}
        // The cursor is not drawn, so it stays where the next digit goes. Marking everything still works.
        onSelect={({ currentTarget: field }) => {
          if (field.selectionStart === field.selectionEnd && field.selectionEnd !== field.value.length) field.setSelectionRange(field.value.length, field.value.length);
        }}
      />
      {PLACES.map((i) => (
        <span key={i} aria-hidden="true" data-next={i === Math.min(value.length, 5) || undefined}>{value[i] ?? ""}</span>
      ))}
    </span>
  );
}
