/** Holi: heaps of colour, the water gun and the splashes. */
import { polar, range, scatter, starPath, type ArtProps, type MotifSet } from "../kit";

const HOLI = ["#ff2d87", "#ffb800", "#00b8a9", "#7b3ff2", "#33c24d", "#ff6a1f"];

function Splash({ x, y, r, colour, salt }: Readonly<{ x: number; y: number; r: number; colour: string; salt: number }>) {
  return (
    <g transform={`translate(${x} ${y})`}>
      <g className="wm-burst" fill={colour}>
        <path d={starPath(0, 0, r * 1.25, 11, 0.4)} opacity="0.75" />
        <circle r={r * 0.55} opacity="0.92" />
        {range(9).map((i) => {
          const [px, py] = polar(0, 0, r * (0.5 + scatter(i, salt, 0.2)), i * 40 + salt * 7);
          return <circle key={i} cx={px} cy={py} r={r * (0.18 + scatter(i, salt + 3, 0.16))} opacity="0.9" />;
        })}
        {range(12).map((i) => {
          const [px, py] = polar(0, 0, r * (1 + scatter(i, salt + 9, 0.6)), i * 30 + salt * 11);
          return <circle key={i} cx={px} cy={py} r={2 + scatter(i, salt + 1, 4)} />;
        })}
      </g>
    </g>
  );
}

/** A brass bowl heaped with one colour. */
function Bowl({ x, colour }: Readonly<{ x: number; colour: string }>) {
  return (
    <g transform={`translate(${x} 0)`}>
      <ellipse cy="1" rx="38" ry="5" fill="#000" opacity="0.16" />
      <path d="M-30-24Q-16-58 0-62q16 4 30 38z" fill={colour} />
      <path d="M-36-24h72q-6 24-36 24t-36-24z" fill="#d9952a" />
      <path d="M-36-24h72" stroke="#ffd75e" strokeWidth="5" strokeLinecap="round" />
    </g>
  );
}

function Pichkari({ spray }: Readonly<{ spray: boolean }>) {
  return (
    <g transform="rotate(-38)">
      <path d="M-46-11h58v22h-58z" fill="#34c6c0" />
      <path d="M-30-11h9v22h-9zM-8-11h9v22h-9z" fill="#ffc233" />
      <path d="M12-6h14v12H12z" fill="#ff4f81" />
      <path d="M-46-3h-14v6h14zM-66-15h7v30h-7z" fill="#ff4f81" />
      {spray && (
        <g className="wm-burst" fill="#ff2d87">
          {range(11).map((i) => (
            <circle key={i} cx={34 + i * 5} cy={(scatter(i, 4, 2) - 1) * (3 + i * 2.2)} r={2.5 + (i % 3) * 1.6} fill={HOLI[i % 3]} />
          ))}
        </g>
      )}
    </g>
  );
}

const THROWS: ReadonlyArray<readonly [number, number, number]> = [
  [92, 90, 46], [262, 70, 52], [176, 138, 56], [300, 168, 38], [56, 178, 40]
];

function PowderHero({ step }: Readonly<ArtProps>) {
  return (
    <g>
      {THROWS.slice(0, step).map(([x, y, r], i) => (
        <Splash key={x} x={x} y={y} r={r} colour={HOLI[i]} salt={i + 1} />
      ))}
      <g transform="translate(0 262)">
        <Bowl x={76} colour={HOLI[0]} />
        <Bowl x={180} colour={HOLI[1]} />
        <Bowl x={284} colour={HOLI[2]} />
      </g>
    </g>
  );
}

const colour: MotifSet = {
  "colour-powder": {
    place: "ground",
    Icon: () => (
      <g>
        <g transform="translate(0 50)">
          <Bowl x={-16} colour={HOLI[0]} />
          <Bowl x={24} colour={HOLI[3]} />
        </g>
        <Splash x={6} y={-28} r={16} colour={HOLI[1]} salt={5} />
      </g>
    ),
    Hero: PowderHero,
    touch: { label: "Throw colour", steps: THROWS.length }
  },
  pichkari: {
    place: "sky",
    Icon: () => (
      <g transform="translate(0 6) scale(0.7)">
        <Pichkari spray />
      </g>
    ),
    Hero: ({ step }) => (
      <g>
        <g transform="translate(140 184) scale(1.6)">
          <Pichkari spray={step > 0} />
        </g>
        {step > 1 && <Splash x={280} y={78} r={48} colour={HOLI[3]} salt={2} />}
        {step > 2 && <Splash x={310} y={196} r={38} colour={HOLI[4]} salt={6} />}
      </g>
    ),
    touch: { label: "Spray colour", steps: 3 }
  }
};

export default colour;
