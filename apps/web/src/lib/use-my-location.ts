/**
 * "My location" for the punch map. The browser's Geolocation API is asked ONLY when the viewer
 * clicks the button, once, and the answer lives in this hook's state: it is never sent to the
 * server, never stored (no localStorage, no query cache), and gone when the map unmounts or the
 * viewer presses clear.
 */
import { useCallback, useEffect, useRef, useState } from "react";

export type MyLocation =
  | { status: "idle" }
  | { status: "locating" }
  | { status: "ok"; lat: number; lng: number; accuracyM: number }
  | { status: "error"; message: string };

export function geolocationMessage(code: number | null): string {
  if (code === 1) return "Location permission was denied. Allow it in your browser's site settings to use this.";
  if (code === 2) return "Your position is not available right now.";
  if (code === 3) return "Finding your position timed out. Try again.";
  return "This browser cannot share its location.";
}

export function useMyLocation() {
  const [loc, setLoc] = useState<MyLocation>({ status: "idle" });
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const locate = useCallback(() => {
    if (typeof window !== "undefined" && window.isSecureContext === false) {
      setLoc({ status: "error", message: "Location needs a secure (https) connection." });
      return;
    }
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      setLoc({ status: "error", message: geolocationMessage(null) });
      return;
    }
    setLoc({ status: "locating" });
    // Deliberate and click-only: the viewer asked for "My location".
    // eslint-disable-next-line sonarjs/no-intrusive-permissions
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        if (alive.current) setLoc({ status: "ok", lat: pos.coords.latitude, lng: pos.coords.longitude, accuracyM: pos.coords.accuracy });
      },
      (err) => {
        if (alive.current) setLoc({ status: "error", message: geolocationMessage(err.code) });
      },
      { enableHighAccuracy: true, timeout: 15_000, maximumAge: 0 }
    );
  }, []);
  const clear = useCallback(() => setLoc({ status: "idle" }), []);
  return { loc, locate, clear };
}
