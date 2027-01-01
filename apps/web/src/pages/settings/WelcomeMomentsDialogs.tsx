/** The windows over the list of holiday designs: preview in a phone frame, edit, ask AI and compare its draft. */
import {
  checkHolidayRecipe,
  WELCOME_MOTIFS,
  WELCOME_MOTIONS,
  WELCOME_PALETTE_IDS,
  WELCOME_PALETTES,
  WELCOME_SCENES,
  WELCOME_TEXT_LIMITS,
  WELCOME_TONES,
  type HolidayRecipe,
  type HolidayWelcomeCard,
  type WelcomeMotif
} from "@timesheet/shared";
import { RotateCcw } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import { HolidayMoment } from "../../components/phone/home/welcome-moments";
import { Button } from "../../components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import { Textarea } from "../../components/ui/textarea";

export const words = (id: string) => id.charAt(0).toUpperCase() + id.slice(1).replaceAll("-", " ");
const yearOf = (card: HolidayWelcomeCard) => Number(card.dates[0]?.date.slice(0, 4)) || new Date().getFullYear();
const SELECT = "focus-ring min-h-[48px] w-full min-w-0 rounded-md border border-input bg-background px-3 text-sm";

function Window({ title, about, close, wide, children }: Readonly<{ title: string; about: string; close: () => void; wide?: boolean; children: ReactNode }>) {
  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogContent className={`max-h-[92dvh] overflow-y-auto p-4 sm:p-6 ${wide ? "max-w-3xl" : ""}`}>
        <DialogHeader>
          <DialogTitle className="break-words pr-8">{title}</DialogTitle>
          <DialogDescription>{about}</DialogDescription>
        </DialogHeader>
        {children}
      </DialogContent>
    </Dialog>
  );
}

/** The whole moment as a phone shows it, playing; "Play again" starts it over. */
export function PhoneFrame({ recipe, name, year }: Readonly<{ recipe: HolidayRecipe; name: string; year: number }>) {
  const [run, setRun] = useState(0);
  return (
    <div className="grid min-w-0 justify-items-center gap-2">
      <div className="relative aspect-[9/19] w-full max-w-[280px] overflow-hidden rounded-[32px] border-8 border-foreground/80" data-testid="welcome-phone">
        <HolidayMoment key={run} recipe={recipe} name={name} year={year} still={false} onDone={() => setRun((n) => n + 1)} />
      </div>
      <Button variant="outline" className="min-h-[48px]" onClick={() => setRun((n) => n + 1)}>
        <RotateCcw className="h-4 w-4" aria-hidden="true" />
        Play again
      </Button>
    </div>
  );
}

export function PreviewDialog({ card, close }: Readonly<{ card: HolidayWelcomeCard; close: () => void }>) {
  return (
    <Window title={card.title} about="How the phone Home greets people on this day." close={close}>
      <PhoneFrame recipe={card.recipe} name={card.title} year={yearOf(card)} />
    </Window>
  );
}

export function AiDialog({ card, busy, create, close }: Readonly<{ card: HolidayWelcomeCard; busy: boolean; create: (wish: string) => void; close: () => void }>) {
  const [wish, setWish] = useState("");
  const id = useId();
  return (
    <Window title={`Create with AI: ${card.title}`} about="AI suggests a picture, colours and words from fixed lists. Nobody sees it until you accept it." close={close}>
      <div className="grid gap-1.5">
        <Label htmlFor={id}>Your wish (optional)</Label>
        <Textarea id={id} value={wish} maxLength={WELCOME_TEXT_LIMITS.wish} placeholder="For example: warm colours, mention the family" onChange={(e) => setWish(e.target.value)} />
        <p className="text-xs text-muted-foreground">
          {wish.length} of {WELCOME_TEXT_LIMITS.wish}. The holiday name and these words are sent to AI, nothing about people.
        </p>
      </div>
      <DialogFooter className="gap-2">
        <Button variant="ghost" className="min-h-[48px]" onClick={close}>
          Cancel
        </Button>
        <Button className="min-h-[48px]" disabled={busy} onClick={() => create(wish.trim())}>
          {busy ? "Creating…" : "Create draft"}
        </Button>
      </DialogFooter>
    </Window>
  );
}

export function DraftDialog({ card, busy, use, drop, close }: Readonly<{ card: HolidayWelcomeCard; busy: boolean; use: () => void; drop: () => void; close: () => void }>) {
  if (!card.draft) return null;
  return (
    <Window title={`New design for ${card.title}`} about="Compare, then use the new one or throw it away." close={close} wide>
      <div className="grid gap-4 sm:grid-cols-2">
        <section className="grid min-w-0 content-start gap-2" aria-label="Design now">
          <h3 className="text-sm font-semibold">Now</h3>
          <PhoneFrame recipe={card.recipe} name={card.title} year={yearOf(card)} />
        </section>
        <section className="grid min-w-0 content-start gap-2" aria-label="New design">
          <h3 className="text-sm font-semibold">New</h3>
          <PhoneFrame recipe={card.draft} name={card.title} year={yearOf(card)} />
        </section>
      </div>
      <DialogFooter className="gap-2">
        <Button variant="outline" className="min-h-[48px]" disabled={busy} onClick={drop}>
          Throw away
        </Button>
        <Button className="min-h-[48px]" disabled={busy} onClick={use}>
          Use this design
        </Button>
      </DialogFooter>
    </Window>
  );
}

function Choice<T extends string>({ label, value, options, name, change }: Readonly<{ label: string; value: T; options: readonly T[]; name?: (v: T) => string; change: (v: T) => void }>) {
  const id = useId();
  return (
    <div className="grid min-w-0 gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <select id={id} className={SELECT} value={value} onChange={(e) => change(e.target.value as T)}>
        {options.map((o) => (
          <option key={o} value={o}>
            {name ? name(o) : words(o)}
          </option>
        ))}
      </select>
    </div>
  );
}

function Pictures({ chosen, change }: Readonly<{ chosen: WelcomeMotif[]; change: (m: WelcomeMotif[]) => void }>) {
  const toggle = (m: WelcomeMotif) => change(chosen.includes(m) ? chosen.filter((x) => x !== m) : [...chosen, m]);
  return (
    <fieldset className="grid min-w-0 gap-1.5">
      <legend className="mb-1.5 text-sm font-medium">Pictures (one to three, the first is the big one)</legend>
      <div className="flex flex-wrap gap-2">
        {WELCOME_MOTIFS.map((m) => {
          const at = chosen.indexOf(m);
          return (
            <button
              key={m}
              type="button"
              aria-pressed={at >= 0}
              disabled={at < 0 && chosen.length >= WELCOME_TEXT_LIMITS.motifs}
              className="focus-ring min-h-[48px] rounded-full border border-border px-3 text-sm disabled:opacity-40 aria-pressed:border-primary aria-pressed:bg-primary/10 aria-pressed:font-semibold"
              onClick={() => toggle(m)}
            >
              {words(m)}
              {at >= 0 && <span className="ml-1.5 text-xs text-primary">{at + 1}</span>}
            </button>
          );
        })}
      </div>
    </fieldset>
  );
}

export function EditDialog({ card, busy, save, close }: Readonly<{ card: HolidayWelcomeCard; busy: boolean; save: (recipe: HolidayRecipe) => void; close: () => void }>) {
  const [recipe, setRecipe] = useState<HolidayRecipe>(card.recipe);
  const put = (patch: Partial<HolidayRecipe>) => setRecipe((r) => ({ ...r, ...patch }));
  const check = checkHolidayRecipe(recipe, card.title);
  const greeting = useId();
  const line = useId();
  return (
    <Window title={`Edit: ${card.title}`} about='Write "{year}" where the year of the holiday belongs.' close={close} wide>
      <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_240px]">
        <div className="grid min-w-0 content-start gap-3">
          <div className="grid gap-1.5">
            <Label htmlFor={greeting}>Greeting</Label>
            <Input id={greeting} className="min-h-[48px]" value={recipe.greeting} maxLength={WELCOME_TEXT_LIMITS.greeting + 2} onChange={(e) => put({ greeting: e.target.value })} />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor={line}>Line under it</Label>
            <Textarea id={line} value={recipe.line} maxLength={WELCOME_TEXT_LIMITS.line + 2} onChange={(e) => put({ line: e.target.value })} />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Choice label="Colours" value={recipe.palette} options={WELCOME_PALETTE_IDS} name={(p) => WELCOME_PALETTES[p].label} change={(palette) => put({ palette })} />
            <Choice label="Scene" value={recipe.scene} options={WELCOME_SCENES} change={(scene) => put({ scene })} />
            <Choice label="Movement" value={recipe.motion} options={WELCOME_MOTIONS} change={(motion) => put({ motion })} />
            <Choice label="Tone" value={recipe.tone} options={WELCOME_TONES} change={(tone) => put({ tone })} />
          </div>
          <Pictures chosen={recipe.motifs} change={(motifs) => put({ motifs })} />
        </div>
        <div className="min-w-0 sm:sticky sm:top-0 sm:self-start">
          <PhoneFrame recipe={check.ok ? check.recipe : card.recipe} name={card.title} year={yearOf(card)} />
        </div>
      </div>
      {!check.ok && (
        <ul role="alert" className="grid gap-1 rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive-ink">
          {check.problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      )}
      <DialogFooter className="gap-2">
        <Button variant="ghost" className="min-h-[48px]" onClick={close}>
          Cancel
        </Button>
        <Button className="min-h-[48px]" disabled={busy || !check.ok} onClick={() => check.ok && save(check.recipe)}>
          {busy ? "Saving…" : "Save design"}
        </Button>
      </DialogFooter>
    </Window>
  );
}
