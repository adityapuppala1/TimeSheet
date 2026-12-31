/** The dotted globe of the phone design. The drawing comes on its own, so that a page does not pay for it before it is shown. */
import { runInBackground } from "../../../lib/run-in-background";
import { cn } from "../../../lib/utils";
import { quietLazy } from "../objects/quiet-lazy";

/** A real place to mark, from data the page already has. */
export interface GlobePlace {
  name: string;
  lat: number;
  lon: number;
}

export interface PhoneGlobeProps {
  /** Width and height in CSS pixels. */
  size?: number;
  /** One picture: no turn, no dragging, nothing for a screen reader. For small and standing uses. Never two turning globes on one page. */
  still?: boolean;
  /** Turns, but only to look at: no dragging, no focus, nothing for a screen reader. */
  decorative?: boolean;
  places?: GlobePlace[];
  /** Holds still for this long before it starts to turn, so that an opening around it is not drawn twice. */
  after?: number;
  className?: string;
}

const GlobeCanvas = quietLazy<PhoneGlobeProps>(() => import("./GlobeCanvas").then((m) => m.default));

export const fetchGlobe = GlobeCanvas.preload;

/** Fetches the drawing ahead of time, for a place that shows it when nothing can be fetched any more. */
export const preloadGlobe = () => runInBackground(GlobeCanvas.preload());

export function PhoneGlobe({ size = 200, className, ...rest }: Readonly<PhoneGlobeProps>) {
  return (
    <span className={cn("block shrink-0", className)} style={{ width: size, height: size }}>
      <GlobeCanvas size={size} {...rest} />
    </span>
  );
}
