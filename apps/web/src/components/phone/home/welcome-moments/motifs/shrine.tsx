/** Shivaratri's bel leaves with the water pot and lamps, and the gudi of Gudi Padwa. */
import { Diya, Marigold, range, type ArtProps, type MotifSet } from "../kit";

/** A bel leaf: three leaflets on one stalk. */
function Bel({ x, y, s = 1, turn = 0 }: Readonly<{ x: number; y: number; s?: number; turn?: number }>) {
  return (
    <g transform={`translate(${x} ${y}) rotate(${turn}) scale(${s})`}>
      <path d="M0 22V0" stroke="#5a8f3c" strokeWidth="3" strokeLinecap="round" />
      {[-62, 0, 62].map((a) => (
        <g key={a} transform={`rotate(${a})`}>
          <path d={`M0 0q-13 ${a ? -14 : -20} 0 ${a ? -32 : -42}q13 ${a ? 18 : 22} 0 ${a ? 32 : 42}z`} fill={a ? "#4c9a45" : "#63b257"} />
          <path d={`M0 -3V${a ? -27 : -37}`} stroke="#cdeaa8" strokeWidth="1.200" />
        </g>
      ))}
    </g>
  );
}

/** A brass water pot with a narrow neck. */
function BrassPot() {
  return (
    <g>
      <ellipse cy="1" rx="34" ry="5" fill="#000" opacity="0.2" />
      <path d="M-16-62h32l-5 12q33 8 33 30 0 20-44 20t-44-20q0-22 33-30z" fill="#d9952a" />
      <ellipse cy="-63" rx="22" ry="6" fill="#ffd75e" />
      <path d="M-40-26q40 14 80 0M-11-50h22" stroke="#ffd75e" strokeWidth="4" fill="none" strokeLinecap="round" />
      <path d="M-30-36q-8 8-7 20" stroke="#fff" strokeOpacity="0.5" strokeWidth="5" fill="none" strokeLinecap="round" />
    </g>
  );
}

/** A thin moon, plain: no star with it. */
const ThinMoon = () => <path d="M10-34A36 36 0 1 0 10 34A46 46 0 0 1 10-34Z" fill="#f3f6fc" />;

const ROW = [52, 108, 252, 308];

function ShivaHero({ step }: Readonly<ArtProps>) {
  return (
    <g>
      <g transform="translate(272 58) rotate(-24)">
        <g className="wm-pop">
          <ThinMoon />
        </g>
      </g>
      <g transform="translate(180 250)">
        <g className="wm-rise">
          <g transform="scale(1.5)">
            <BrassPot />
          </g>
          <Bel x={-34} y={-104} s={1.15} turn={-42} />
          <Bel x={34} y={-104} s={1.15} turn={42} />
          <Bel x={0} y={-118} s={1.4} />
        </g>
      </g>
      <Bel x={62} y={92} s={0.9} turn={-24} />
      {ROW.map((x, i) => (
        <Diya key={x} x={x} y={i === 1 || i === 2 ? 282 : 266} s={0.82} lit={step > 0} delay={i * 0.3} />
      ))}
    </g>
  );
}

/** The gudi: a bamboo pole with bright silk, an upturned pot on top, neem leaves, a garland and a sugar string. */
function Gudi() {
  return (
    <g>
      <path d="M-4 0l8-6 18-226-8-1z" fill="#c99a4b" />
      {range(6).map((i) => (
        <path key={i} d={`M${-1 + i * 2.8} ${-26 - i * 34}h10`} stroke="#8a5a2b" strokeWidth="3" />
      ))}
      <g transform="translate(18 -222)">
        <g className="wm-sway">
          <path d="M-2 2q-40 8-46 56l10 44 12-12 12 16 14-14 10 10q10-62-12-100z" fill="#d81b60" />
          <path d="M-44 70l42-6M-40 88l46-7" stroke="#ffd75e" strokeWidth="6" />
          <path d="M-14 8q-18 30-16 76M2 12q0 30 2 70" stroke="#8e0e3f" strokeWidth="3" fill="none" />
        </g>
        {[-64, -28, 40, 76].map((a) => (
          <g key={a} transform={`rotate(${a})`}>
            <path d="M0 0q-11-24 0-50 11 24 0 50z" fill="#2f8f43" />
            <path d="M0-4v-40" stroke="#bfe58a" strokeWidth="1.200" />
          </g>
        ))}
        {range(11).map((i) => {
          const a = (i / 10) * Math.PI;
          return <Marigold key={i} x={Math.cos(a) * 30} y={8 + Math.sin(a) * 36} r={9} colour={i % 2 ? "#fff6e0" : "#ff9a1f"} />;
        })}
        {range(5).map((i) => (
          <circle key={i} cx={30 + i * 2} cy={14 + i * 13} r="6" fill={i % 2 ? "#fff" : "#ffb930"} />
        ))}
        {/* The pot, mouth down. */}
        <path d="M-17 4h34l-6-12q18-6 18-18 0-16-29-16t-29 16q0 12 18 18z" fill="#e0a23a" />
        <ellipse cy="4" rx="19" ry="5" fill="#b9780f" />
        <path d="M-27-24q27 10 54 0" stroke="#fff3d6" strokeWidth="4" fill="none" />
        <circle cy="-42" r="5" fill="#e5383b" />
      </g>
    </g>
  );
}

const shrine: MotifSet = {
  "bel-leaves": {
    place: "ground",
    Icon: () => (
      <g>
        <Bel x={-16} y={12} turn={-26} />
        <Bel x={16} y={18} turn={28} />
        <Bel x={0} y={-4} s={1.1} />
      </g>
    ),
    Hero: ShivaHero,
    absorbs: ["diya", "lotus"],
    touch: { label: "Light the lamps", steps: 1 }
  },
  gudi: {
    place: "ground",
    Icon: () => (
      <g transform="translate(-2 50) scale(0.36)">
        <Gudi />
      </g>
    ),
    Hero: () => (
      <g>
        <g transform="translate(166 272) scale(1.02)">
          <g className="wm-rise">
            <Gudi />
          </g>
        </g>
        <g className="wm-pop">
          <Marigold x={70} y={248} r={17} />
          <Marigold x={98} y={262} r={12} colour="#ff6a3d" />
          <Marigold x={292} y={246} r={17} colour="#ff6a3d" />
          <Marigold x={264} y={262} r={12} />
        </g>
      </g>
    ),
    absorbs: ["mango-leaves", "marigold"]
  }
};

export default shrine;
