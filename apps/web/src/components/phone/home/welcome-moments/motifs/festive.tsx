/** The rakhi, the flute with its feather, the drum and the bow. */
import { ButterPot } from "./harvest";
import { at, Bloom, Diya, Marigold, polar, range, swag, type ArtProps, type MotifSet } from "../kit";

/** The thread with its flower. Untied it lies open; tied, the ends draw together. */
function Rakhi({ tied }: Readonly<{ tied: boolean }>) {
  const end = tied ? "M26 0q40 4 52 26M-26 0q-40 4-52 26" : "M26 0q50-6 110 10M-26 0q-50-6-110 10";
  return (
    <g>
      <path d={end} stroke="#e5383b" strokeWidth="6" fill="none" strokeLinecap="round" />
      <path d={end} stroke="#ffd75e" strokeWidth="6" fill="none" strokeDasharray="3 9" />
      {[-1, 1].map((s) => (
        <g key={s} transform={`translate(${s * (tied ? 78 : 136)} ${tied ? 26 : 10})`}>
          <circle r="6" fill="#ffd75e" />
          <path d="M-4 4l-5 18M0 5v20M4 4l5 18" stroke="#e5383b" strokeWidth="3" strokeLinecap="round" />
        </g>
      ))}
      <Bloom x={0} y={0} r={42} colour="#e5383b" petals={14} heart="#ffd75e" />
      <Bloom x={0} y={0} r={28} colour="#ffd75e" petals={10} heart="#0d9488" />
      {range(8).map((i) => {
        const [x, y] = polar(0, 0, 16, i * 45);
        return <circle key={i} cx={x} cy={y} r="3" fill="#fff" />;
      })}
      <circle r="8" fill="#b5179e" />
    </g>
  );
}

/** A bamboo flute with a peacock feather tied to it. */
function Flute() {
  return (
    <g>
      <g transform="translate(24 -14) rotate(34)">
        <path d="M0 14Q8-30 0-70" stroke="#7a9a4a" strokeWidth="2.500" fill="none" />
        <path d="M0-92q40 24 16 66Q0-6-16-26q-24-42 16-66z" fill="#2f9e6e" />
        <ellipse cy="-52" rx="20" ry="27" fill="#d9a520" />
        <ellipse cy="-48" rx="14" ry="19" fill="#0f7c8c" />
        <ellipse cy="-43" rx="8" ry="11" fill="#1e2a78" />
      </g>
      <g transform="rotate(-14)">
        <rect x="-100" y="-9" width="200" height="18" rx="9" fill="#e0a94f" />
        <path d="M-84-9v18M-76-9v18M78-9v18" stroke="#8a5a2b" strokeWidth="3" />
        {[-34, -12, 10, 32, 54].map((x) => (
          <circle key={x} cx={x} r="4" fill="#6b3d1e" />
        ))}
        <path d="M22 9q-4 26 10 40M22 9q14 18 8 44" stroke="#e5383b" strokeWidth="3" fill="none" />
      </g>
    </g>
  );
}

function Drum() {
  return (
    <g>
      <path d="M-58-70h116q14 34 0 70H-58q-14-36 0-70z" fill="#c0392b" />
      <path d="M-52-70L-30 0l22-70 22 70 22-70 22 70" stroke="#ffd75e" strokeWidth="3" fill="none" />
      <ellipse cy="-70" rx="58" ry="14" fill="#f7e3bd" stroke="#ffd75e" strokeWidth="5" />
      <path d="M-62 0q62 22 124 0" stroke="#ffd75e" strokeWidth="6" fill="none" />
    </g>
  );
}

const Stick = ({ side }: Readonly<{ side: 1 | -1 }>) => (
  <g transform={`scale(${side} 1)`}>
    <path d="M30-84l46-40" stroke="#e8c37a" strokeWidth="8" strokeLinecap="round" />
    <circle cx="30" cy="-84" r="9" fill="#f7e3bd" />
  </g>
);

function DrumHero({ step }: Readonly<ArtProps>) {
  return (
    <g>
      <g transform="translate(180 250) scale(1.3)">
        <g key={step} className="wm-beat">
          <Drum />
          <Stick side={1} />
          <Stick side={-1} />
        </g>
        <Marigold x={-92} y={-8} r={16} />
        <Marigold x={92} y={-8} r={16} colour="#ff6a3d" />
      </g>
      {step > 0 && (
        <g key={`beat-${step}`} fill="#fff3c4">
          {range(6).map((i) => (
            <g key={i} transform={`translate(${44 + i * 55} ${40 + (i % 2) * 34})`}>
              <g className="wm-burst" style={at(i * 0.06)}>
                <ellipse rx="8" ry="6" />
                <path d="M7 0v-26l12 6" stroke="#fff3c4" strokeWidth="3" fill="none" />
              </g>
            </g>
          ))}
        </g>
      )}
    </g>
  );
}

function Bow() {
  return (
    <g transform="rotate(-24)">
      <path d="M-30-74q92 74 0 148" stroke="#a9682e" strokeWidth="9" fill="none" strokeLinecap="round" />
      <path d="M-30-74L-46 0l16 74" stroke="#fff" strokeWidth="2" fill="none" />
      <path d="M-60 0H62" stroke="#ffd75e" strokeWidth="5" strokeLinecap="round" />
      <path d="M58-10L84 0 58 10z" fill="#e8ecf2" />
      <path d="M-46 0l-18-12h14l16 12-16 12h-14z" fill="#e5383b" />
    </g>
  );
}

const festive: MotifSet = {
  rakhi: {
    place: "sky",
    Icon: () => (
      <g className="wm-pop" transform="scale(0.5)">
        <Rakhi tied />
      </g>
    ),
    Hero: ({ step }) => (
      <g transform="translate(180 136) scale(1.25)">
        <g key={step} className="wm-pop">
          <Rakhi tied={step > 0} />
        </g>
      </g>
    ),
    touch: { label: "Tie the rakhi", steps: 1 }
  },
  "flute-feather": {
    place: "sky",
    Icon: () => (
      <g className="wm-drift" transform="scale(0.48)">
        <Flute />
      </g>
    ),
    Hero: ({ also, step }) =>
      also.has("butter-pot") ? (
        <g>
          <g transform="translate(180 128) scale(0.92)">
            <ButterPot broken={step > 0} />
          </g>
          <g transform="translate(176 212) scale(1.15)">
            <g className="wm-drift">
              <Flute />
            </g>
          </g>
        </g>
      ) : (
        <g transform="translate(176 172) scale(1.35)">
          <g className="wm-drift">
            <Flute />
          </g>
        </g>
      ),
    absorbs: ["butter-pot"],
    touch: { label: "Break the butter pot", steps: 1 }
  },
  drum: {
    place: "ground",
    Icon: () => (
      <g transform="translate(0 44) scale(0.62)">
        <Drum />
        <Stick side={1} />
        <Stick side={-1} />
      </g>
    ),
    Hero: DrumHero,
    touch: { label: "Play the drum", steps: 3 }
  },
  bow: {
    place: "sky",
    Icon: () => (
      <g className="wm-drift" transform="scale(0.55)">
        <Bow />
      </g>
    ),
    Hero: ({ also, step }) => (
      <g>
        {also.has("marigold") && (
          <g>
            {range(21).map((i) => {
              const [x, y] = swag(i, 21, 34);
              return <Marigold key={i} x={x} y={y + 6} r={11} colour={i % 2 ? "#ff6a3d" : "#ff9a1f"} />;
            })}
          </g>
        )}
        <g transform="translate(180 142) scale(1.3)">
          <g className="wm-drift">
            <Bow />
          </g>
        </g>
        {also.has("diya") && (
          <g>
            <Diya x={86} y={256} s={1.1} lit={step > 0} />
            <Diya x={274} y={256} s={1.1} lit={step > 0} />
          </g>
        )}
      </g>
    ),
    absorbs: ["marigold", "diya"],
    touch: { label: "Light the lamps", steps: 1 }
  }
};

export default festive;
