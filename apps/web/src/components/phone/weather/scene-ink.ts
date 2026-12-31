/**
 * The colours of the weather. Words of the head may stand on a cloud, so the clouds keep the contrast of every sky: light clouds under dark
 * words, dark or thin ones under white words (tests/unit/phone-weather.test.ts measures it).
 */
export interface CloudInk {
  fill: string;
  opacity: number;
  line: string;
  drop: string;
  flake: string;
  haze: string;
  fogWidth: number;
}

type Pair = Readonly<Record<"dry" | "wet", CloudInk>>;

export const CLOUDS: Readonly<Record<"light" | "classic" | "professional", Pair>> = {
  light: {
    dry: { fill: "#ffffff", opacity: 0.9, line: "rgb(20 32 58 / 0.08)", drop: "#3f7fd0", flake: "#ffffff", haze: "rgb(255 255 255 / 0.75)", fogWidth: 12 },
    wet: { fill: "#dfe8ee", opacity: 0.92, line: "rgb(20 32 58 / 0.12)", drop: "#4a86cf", flake: "#ffffff", haze: "rgb(255 255 255 / 0.75)", fogWidth: 12 }
  },
  classic: {
    dry: { fill: "#ffffff", opacity: 0.08, line: "rgb(255 255 255 / 0.4)", drop: "#9cc6f5", flake: "rgb(255 255 255 / 0.85)", haze: "rgb(255 255 255 / 0.12)", fogWidth: 12 },
    wet: { fill: "#0c1226", opacity: 0.35, line: "rgb(255 255 255 / 0.4)", drop: "rgb(156 198 245 / 0.75)", flake: "rgb(255 255 255 / 0.85)", haze: "rgb(255 255 255 / 0.12)", fogWidth: 12 }
  },
  professional: {
    dry: { fill: "#04262d", opacity: 0.45, line: "rgb(255 255 255 / 0.5)", drop: "#5cc5d2", flake: "rgb(255 255 255 / 0.85)", haze: "rgb(255 255 255 / 0.4)", fogWidth: 2 },
    wet: { fill: "#031c22", opacity: 0.6, line: "rgb(255 255 255 / 0.42)", drop: "rgb(92 197 210 / 0.8)", flake: "rgb(255 255 255 / 0.85)", haze: "rgb(255 255 255 / 0.4)", fogWidth: 2 }
  }
};
