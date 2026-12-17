import type { ComponentProps } from "react";
import { useEffect, useState } from "react";
import { countUpTarget } from "../../../lib/hr-ui-kit";
import { useCountUp, usePrefersReducedMotion } from "../../../lib/use-motion";
import { StatCard } from "../../ui/stat-card";

const fmt = (n: number) => n.toLocaleString("en-US");

function Rolling({ value }: Readonly<{ value: number }>) {
  const reduced = usePrefersReducedMotion();
  // Start at 0 and move to the value after mount, so the first paint rolls up.
  const [target, setTarget] = useState(reduced ? value : 0);
  useEffect(() => setTarget(value), [value]);
  const shown = useCountUp(target, reduced);
  return (
    <>
      <span aria-hidden="true" className="tabular-nums">{fmt(shown)}</span>
      <span className="sr-only">{fmt(value)}</span>
    </>
  );
}

type Props = Omit<ComponentProps<typeof StatCard>, "value"> & {
  value: number | string | null;
  /** The viewer may not see this value: prints dots and never touches the number. */
  masked?: boolean;
};

/** StatCard whose whole-number value counts up once. Text and masked values render as they are. */
export function HrStatTile({ value, masked = false, ...props }: Readonly<Props>) {
  if (masked) return <StatCard {...props} value="••••" />;
  const target = countUpTarget(value, masked);
  return <StatCard {...props} value={target === null ? (value ?? "-") : <Rolling value={target} />} />;
}
