/** Kites, balloons, confetti, ribbons and the globe. */
import { at, Marigold, PARTY, range, scatter, swag, type ArtProps, type MotifSet } from "../kit";

/** A diamond kite with its bow of sticks and a tail, about 60 x 80 round (0, 0). */
function Kite({ a, b }: Readonly<{ a: string; b: string }>) {
  return (
    <g>
      <path d="M0-40L30-6 0 36-30-6z" fill={a} />
      <path d="M0-40L30-6H0zM0 36L-30-6H0z" fill={b} />
      <path d="M0-40V36M-30-6Q0-22 30-6" stroke="#3a2a1c" strokeWidth="1.800" fill="none" />
      <path d="M0 36l-12 15h24z" fill={a} />
      <path d="M0 51q-16 14 0 26t-4 28" stroke="#fff" strokeOpacity="0.8" strokeWidth="1.500" fill="none" />
      {[60, 77, 93].map((y, i) => (
        <path key={y} d={`M${i % 2 ? 2 : -5} ${y}l-8-5v10zm0 0l8-5v10z`} fill={i % 2 ? a : b} />
      ))}
    </g>
  );
}

const TRI = ["#ff9933", "#ffffff", "#138808"];

/** Three kites climbing; each tug takes them higher. On the national days they fly in saffron, white and green. */
function KiteHero({ step, national }: Readonly<ArtProps>) {
  const colours = national ? [[TRI[0], "#e06f00"], ["#fff", "#cfd8e3"], [TRI[2], "#0b5c05"]] : [["#ff4f81", "#c92a5c"], ["#ffc233", "#f08c00"], ["#34c6c0", "#14807f"]];
  const kites = [
    [92, 138, 1.15, -14],
    [206, 96, 1.35, 10],
    [290, 164, 0.95, 20]
  ];
  return (
    <g style={{ transform: `translateY(${-step * 10}px)` }} className="wm-lift">
      {kites.map(([x, y, s, turn], i) => (
        <g key={x} className="wm-climb" style={at(i * 0.35)}>
          <path d={`M${x} ${y}Q${150 + i * 10} 250 150 330`} stroke="#fff" strokeOpacity="0.55" strokeWidth="1.200" fill="none" />
          <g transform={`translate(${x} ${y}) rotate(${turn}) scale(${s})`}>
            <Kite a={colours[i][0]} b={colours[i][1]} />
          </g>
        </g>
      ))}
    </g>
  );
}

function Balloon({ colour }: Readonly<{ colour: string }>) {
  return (
    <g>
      <path d="M0 16q-9 14 0 24t-2 20" stroke="#fff" strokeOpacity="0.7" strokeWidth="1.500" fill="none" />
      <ellipse cy="-16" rx="22" ry="27" fill={colour} />
      <path d="M-5 14h10l-5-5z" fill={colour} />
      <ellipse cx="-8" cy="-26" rx="5" ry="9" fill="#fff" opacity="0.45" />
    </g>
  );
}

function Pieces({ n, w, h }: Readonly<{ n: number; w: number; h: number }>) {
  return (
    <g>
      {range(n).map((i) => (
        <g key={i} className="wm-fall" style={at(scatter(i, 3, 1.4))}>
          <rect x={scatter(i, 1, w)} y={scatter(i, 2, h)} width="6" height="11" rx="2" fill={PARTY[i % 6]} transform={`rotate(${i * 47} ${scatter(i, 1, w) + 3} ${scatter(i, 2, h) + 5})`} />
        </g>
      ))}
    </g>
  );
}

/** Ribbons in three colours hung across, with rosettes. Colours only: no flag, no writing. */
function Ribbons({ drop }: Readonly<{ drop: number }>) {
  return (
    <g>
      {TRI.map((c, k) => (
        <path key={c} className="wm-draw" pathLength={1} style={at(k * 0.2)} d={`M-10 ${k * 11}Q90 ${drop + k * 11} 180 ${k * 11}T370 ${k * 11}`} stroke={c} strokeWidth="10" fill="none" />
      ))}
      {[4, 180, 356].map((x, i) => (
        <g key={x} transform={`translate(${x} 12)`}>
          <g className="wm-pop" style={at(0.7 + i * 0.15)}>
            <path d="M-8 6L-14 38l8-5 6 7V8z" fill={TRI[0]} />
            <path d="M8 6l6 32-8-5-6 7V8z" fill={TRI[2]} />
            <circle r="17" fill={TRI[0]} />
            <circle r="11" fill="#fff" />
            <circle r="5.500" fill={TRI[2]} />
          </g>
        </g>
      ))}
    </g>
  );
}

function Globe({ r }: Readonly<{ r: number }>) {
  return (
    <g transform={`scale(${r / 40})`}>
      <circle r="40" fill="#3f8efc" />
      <path d="M-34-20q16-14 30-6 4 9-6 12-1 11-12 12-9 8-6 16-12-8-12-20zM8-8q18-9 30 6-1 20-16 28-9-3-6-12-11-9-8-22z" fill="#52c78a" />
      <ellipse rx="56" ry="13" fill="none" stroke="#fff" strokeOpacity="0.8" strokeWidth="3" transform="rotate(-14)" />
    </g>
  );
}

const sky: MotifSet = {
  kite: {
    place: "sky",
    Icon: () => (
      <g className="wm-climb" transform="rotate(14)">
        <g transform="translate(0 -8) scale(0.85)">
          <Kite a="#ff4f81" b="#ffc233" />
        </g>
      </g>
    ),
    Hero: KiteHero,
    touch: { label: "Tug the strings", steps: 3 }
  },
  balloon: {
    place: "sky",
    Icon: () => (
      <g className="wm-climb">
        <g transform="translate(-16 4) scale(0.9)">
          <Balloon colour="#ff4f81" />
        </g>
        <g transform="translate(18 -10)">
          <Balloon colour="#ffc233" />
        </g>
      </g>
    ),
    Hero: () => (
      <g>
        {[70, 125, 180, 235, 290].map((x, i) => (
          <g key={x} className="wm-climb" style={at(i * 0.2)}>
            <g transform={`translate(${x} ${i % 2 ? 90 : 150}) scale(1.5)`}>
              <Balloon colour={PARTY[i]} />
            </g>
          </g>
        ))}
      </g>
    )
  },
  confetti: {
    place: "top",
    wide: true,
    Icon: () => <Pieces n={26} w={354} h={200} />,
    Hero: () => <Pieces n={56} w={354} h={260} />
  },
  "tricolour-ribbon": {
    place: "top",
    wide: true,
    Icon: () => <Ribbons drop={40} />,
    Hero: (p) => (
      <g>
        <g transform="translate(0 18)">
          <Ribbons drop={58} />
        </g>
        {p.also.has("kite") ? (
          <g transform="translate(0 20)">
            <KiteHero {...p} />
          </g>
        ) : (
          <g transform="translate(0 150)">
            <g className="wm-pop">
              <path d="M158 40l-22 66 18-8 12 18 14-52zM202 40l22 66-18-8-12 18-14-52z" fill={TRI[2]} />
              {range(18).map((i) => {
                const a = (i * Math.PI) / 9;
                return <circle key={i} cx={180 + Math.cos(a) * 46} cy={18 + Math.sin(a) * 46} r="11" fill={TRI[0]} />;
              })}
              <circle cx="180" cy="18" r="46" fill={TRI[0]} />
              <circle cx="180" cy="18" r="32" fill="#fff" />
              <circle cx="180" cy="18" r="17" fill={TRI[2]} />
            </g>
            <g transform="translate(0 -46)">
              {range(12).map((i) => {
                const [x, y] = swag(i, 12, 24);
                return <path key={i} className="wm-pop" style={at(1 + i * 0.06)} d={`M${x - 12} ${y}h24l-12 30z`} fill={TRI[i % 3]} />;
              })}
            </g>
          </g>
        )}
        {p.also.has("marigold") &&
          [40, 74, 286, 320].map((x, i) => <Marigold key={x} x={x} y={246 - (i % 2) * 12} r={20 - (i % 2) * 4} colour={i % 2 ? "#ff6a3d" : "#ff9a1f"} />)}
      </g>
    ),
    absorbs: ["kite", "marigold"]
  },
  globe: {
    place: "sky",
    Icon: () => (
      <g className="wm-pop">
        <Globe r={32} />
      </g>
    ),
    Hero: () => (
      <g transform="translate(180 150)">
        <g className="wm-pop">
          <Globe r={78} />
        </g>
      </g>
    )
  }
};

export default sky;
