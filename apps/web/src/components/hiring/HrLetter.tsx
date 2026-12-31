/** An offer letter as it will read: plain text, filled values highlighted for the preparer (`plain` for the candidate), the pay table where the letter asks for it. */
import { formatHrPay, hrPayTotal, type HrLetterPart, type HrOfferPay } from "@timesheet/shared";

/** `money`: letters write "INR 24,00,000" (the default); a screen that is not a letter passes payText. */
export function HrPayTable({ pay, caption = "Annual pay", money = formatHrPay }: Readonly<{ pay: HrOfferPay; caption?: string; money?: typeof formatHrPay }>) {
  return (
    <table className="w-full text-sm">
      <caption className="sr-only">{caption}</caption>
      <thead>
        <tr className="border-b border-border text-xs text-muted-foreground">
          <th scope="col" className="py-1 text-left font-medium">Component</th>
          <th scope="col" className="py-1 text-right font-medium">Amount</th>
        </tr>
      </thead>
      <tbody>
        {pay.lines.map((l) => (
          <tr key={l.label} className="border-b border-border">
            <td className="break-words py-1.5 pr-2">{l.label}</td>
            <td className="py-1.5 text-right tabular-nums">{money(l.amount, pay.currency)}</td>
          </tr>
        ))}
        <tr className="font-semibold">
          <td className="py-1.5 pr-2">Total</td>
          <td className="py-1.5 text-right tabular-nums">{money(hrPayTotal(pay), pay.currency)}</td>
        </tr>
      </tbody>
    </table>
  );
}

export function HrLetterSheet({ company, parts, pay, accentClass = "", plain = false }: Readonly<{ company: string; parts: HrLetterPart[]; pay: HrOfferPay; accentClass?: string; plain?: boolean }>) {
  const blocks: Array<{ key: number; texts: HrLetterPart[] | null }> = [];
  parts.forEach((part, i) => {
    const last = blocks.at(-1);
    if (part.kind === "PAY_TABLE") blocks.push({ key: i, texts: null });
    else if (last?.texts) last.texts.push(part);
    else blocks.push({ key: i, texts: [part] });
  });
  return (
    <article aria-label="Offer letter" className="grid min-w-0 gap-3 rounded-lg border border-border bg-background p-4 text-sm">
      {company && <b className={`break-words ${accentClass}`}>{company}</b>}
      {blocks.map((block) =>
        block.texts === null ? (
          <HrPayTable key={block.key} pay={pay} />
        ) : (
          <p key={block.key} className="whitespace-pre-wrap break-words">
            {block.texts.map((t, i) => {
              if (t.kind !== "TEXT") return null;
              if (t.filled && !plain) return <mark key={`${block.key}-${i}`} className="rounded-sm bg-primary/15 px-0.5 text-foreground">{t.text}</mark>;
              // The grid gap already separates a paragraph from the pay table: blank lines at its ends would double it.
              const head = i === 0 ? t.text.replace(/^\s*\n/, "") : t.text;
              return i === block.texts!.length - 1 ? head.trimEnd() : head;
            })}
          </p>
        )
      )}
    </article>
  );
}
