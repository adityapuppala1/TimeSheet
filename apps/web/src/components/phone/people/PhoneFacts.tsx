/** Facts of a record as rows, what each is above what it says. */
import "./people.css";

export function PhoneFacts({ of }: Readonly<{ of: ReadonlyArray<readonly [string, string]> }>) {
  return (
    <dl className="ph-facts">
      {of.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}
