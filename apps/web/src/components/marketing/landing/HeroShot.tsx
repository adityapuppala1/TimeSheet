/**
 * WHAT: the dashboard screenshot that rises over the hero's lower edge, in a browser frame with an address
 * bar, tilted back and settling flat once it first comes on screen (the mock's `.browser.tilt`).
 *
 * The tilt is a transform on THIS wrapper (the frame inside is untouched), applied once and never
 * re-triggered. It is flat, and never animates, on a phone (under 768px) and under reduced motion; both
 * are decided in landing.css so the first paint is already right and no script has to guess.
 */
import { useEffect, useRef, useState } from "react";
import { ScreenshotFrame } from "../ScreenshotFrame";
import "./landing.css";

export function HeroShot({ src, alt, url }: { src: string; alt: string; url: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [settled, setSettled] = useState(false);

  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    if (typeof IntersectionObserver === "undefined") {
      setSettled(true);
      return;
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry?.isIntersecting) return;
        setSettled(true);
        observer.disconnect();
      },
      { threshold: 0.2 }
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  return (
    <div className="landing-tilt-stage">
      <div ref={ref} data-settled={settled} className="landing-tilt">
        <ScreenshotFrame src={src} alt={alt} url={url} priority />
      </div>
    </div>
  );
}
