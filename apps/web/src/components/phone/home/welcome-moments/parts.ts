/**
 * The drawings are fetched when they are needed: one scene, and the one or two files that hold the design's motifs. What has
 * been fetched once is kept, so that a second picture of the same kind is drawn at once.
 */
import type { HolidayRecipe, WelcomeMotif, WelcomeScene } from "@timesheet/shared";
import type { ComponentType } from "react";
import { useEffect, useState } from "react";
import type { Motif, MotifSet } from "./kit";
import type { SceneProps } from "./scenes/shared";

const scenes = import.meta.glob<{ default: ComponentType<Readonly<SceneProps>> }>(["./scenes/*.tsx", "!./scenes/shared.tsx"]);
const sets = import.meta.glob<{ default: MotifSet }>("./motifs/*.tsx");

export const FILE_OF: Readonly<Record<WelcomeMotif, string>> = {
  diya: "lights", rangoli: "lights", lantern: "lights", "mosque-lamp": "lights", crescent: "lights", candle: "lights",
  kite: "sky", balloon: "sky", confetti: "sky", "tricolour-ribbon": "sky", globe: "sky",
  "pongal-pot": "harvest", sugarcane: "harvest", wheat: "harvest", "butter-pot": "harvest", modak: "harvest", "mango-leaves": "harvest",
  tree: "winter", star: "winter", snow: "winter", gift: "winter", bell: "winter",
  firework: "newyear", clock: "newyear", "year-number": "newyear",
  "colour-powder": "colour", pichkari: "colour",
  marigold: "flowers", "flower-carpet": "flowers", boat: "flowers", lotus: "flowers", "olive-branch": "flowers",
  rakhi: "festive", "flute-feather": "festive", drum: "festive", bow: "festive",
  "bel-leaves": "shrine", gudi: "shrine", "hill-fort": "state", jasmine: "state",
  "spinning-wheel": "civic", book: "civic", gear: "civic"
};

export interface Parts {
  Scene: ComponentType<Readonly<SceneProps>>;
  motifs: Array<{ id: WelcomeMotif; motif: Motif }>;
}

const done = new Map<string, Parts>();

async function load(scene: WelcomeScene, ids: WelcomeMotif[]): Promise<Parts> {
  const [sceneModule, motifs] = await Promise.all([
    scenes[`./scenes/${scene}.tsx`](),
    Promise.all(ids.map(async (id) => ({ id, motif: (await sets[`./motifs/${FILE_OF[id]}.tsx`]()).default[id] })))
  ]);
  return { Scene: sceneModule.default, motifs };
}

export function useParts({ scene, motifs }: Pick<HolidayRecipe, "scene" | "motifs">): Parts | null {
  const key = `${scene}|${motifs.join()}`;
  const [, setReady] = useState("");
  useEffect(() => {
    if (done.has(key)) return;
    let on = true;
    // A drawing that cannot be fetched (offline) leaves the colours and the words.
    load(scene, motifs).then(
      (parts) => {
        done.set(key, parts);
        if (on) setReady(key);
      },
      () => {}
    );
    return () => {
      on = false;
    };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return done.get(key) ?? null;
}
