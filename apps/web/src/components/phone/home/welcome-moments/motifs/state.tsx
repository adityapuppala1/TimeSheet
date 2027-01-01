/** State days with their own picture: a fort on its hill, and jasmine with yellow tangedu blossom. */
import { at, Bloom, polar, range, scatter, swag, type MotifSet } from "../kit";

/** A string of flags, in one family of colours. No flag of any state, no writing. */
function Bunting({ y, drop, colours }: Readonly<{ y: number; drop: number; colours: readonly string[] }>) {
  return (
    <g transform={`translate(0 ${y})`}>
      <path d={`M0 0Q180 ${drop * 2} 360 0`} stroke="#8a5a2b" strokeWidth="1.500" fill="none" />
      {range(12).map((i) => {
        const [x, dy] = swag(i, 12, drop);
        return <path key={i} className="wm-pop" style={at(i * 0.05)} d={`M${x - 11} ${dy}h22l-4 14 4 14-11-9-11 9 4-14z`} fill={colours[i % colours.length]} />;
      })}
    </g>
  );
}

const merlons = (x: number, y: number, n: number) => range(n).map((i) => `M${x + i * 14} ${y}v-6q4-6 8 0v6z`).join("");

/** A hill fort: ridges, walls with rounded battlements, bastions and a gate. */
function Fort() {
  return (
    <g>
      <path d="M-220 20q60-104 120-92t80-40q50-30 90 4t70 40q50 20 90 88z" fill="#8c5a3c" />
      <path d="M-200 20q70-70 130-52t100-18 90 26 70 44z" fill="#6f4430" />
      <g fill="#c98a4f">
        <path d="M-92-92h190v30h-190z" />
        <path d={merlons(-92, -92, 14)} />
        <path d="M-112-56v-56q16-8 32 0v56zM86-56v-56q16-8 32 0v56zM-22-62v-62h50v62z" />
        <path d={merlons(-110, -112, 2) + merlons(88, -112, 2) + merlons(-22, -124, 4)} />
        <path d="M-150-26q40-30 70-34v14q-34 6-64 30zM150-22q-30-30-56-38v14q24 10 46 32z" />
      </g>
      <path d="M-11-62v-26q14-18 28 0v26zM-100-84h8v12h-8zM98-84h8v12h-8z" fill="#4a2a1c" />
      <path d="M3-130v-34" stroke="#4a2a1c" strokeWidth="3" />
      <path d="M4-164q16-4 34 8-18 2-34 12z" fill="#ff8f1f" />
    </g>
  );
}

const SAFFRON = ["#ff8f1f", "#ffb347", "#f26b0f"];
const PINKS = ["#e0457b", "#f78fb3", "#b5179e"];

/** A head of jasmine: small white stars. */
function Jasmine({ x, y, r }: Readonly<{ x: number; y: number; r: number }>) {
  return (
    <g>
      {range(5).map((i) => {
        const [px, py] = polar(x, y, r * 0.55, i * 72);
        return <ellipse key={i} cx={px} cy={py} rx={r * 0.26} ry={r * 0.55} fill="#fff" stroke="#e8c9d4" strokeWidth="0.800" transform={`rotate(${i * 72} ${px} ${py})`} />;
      })}
      <circle cx={x} cy={y} r={r * 0.22} fill="#ffd23f" />
    </g>
  );
}

/** Yellow tangedu sprays and jasmine, in a brass vase. */
function Spray() {
  const stems = [
    [-96, -118], [-58, -160], [-16, -182], [30, -174], [70, -150], [100, -108]
  ];
  return (
    <g>
      {stems.map(([x, y], i) => (
        <g key={`${x},${y}`} className="wm-pop" style={at(i * 0.18)}>
          <path d={`M0-56Q${x * 0.3} ${y * 0.9} ${x} ${y}`} stroke="#3f8f3a" strokeWidth="3" fill="none" />
          {range(5).map((k) => (
            <g key={k}>
              <ellipse cx={x * (0.4 + k * 0.1) - 9} cy={y * (0.5 + k * 0.09)} rx="10" ry="4" fill="#57a34a" transform={`rotate(${-30 + k * 25} ${x * (0.4 + k * 0.1) - 9} ${y * (0.5 + k * 0.09)})`} />
              <Bloom x={x + (scatter(k, i + 1, 40) - 20)} y={y + (scatter(k, i + 7, 34) - 10)} r={9} colour="#ffd000" heart="#d98a00" petals={5} />
            </g>
          ))}
        </g>
      ))}
      {[[-46, -96], [4, -118], [50, -92], [-6, -78], [-70, -68], [72, -64], [30, -140], [-36, -138]].map(([x, y], i) => (
        <g key={`${x},${y}`} className="wm-pop" style={at(0.8 + i * 0.08)}>
          <Jasmine x={x} y={y} r={14} />
        </g>
      ))}
      <path d="M-42-62h84q-4 20-18 30l10 32h-68l10-32q-14-10-18-30z" fill="#d9952a" />
      <path d="M-42-62h84M-24-30h48" stroke="#ffd75e" strokeWidth="5" strokeLinecap="round" />
    </g>
  );
}

const state: MotifSet = {
  "hill-fort": {
    place: "ground",
    Icon: () => (
      <g transform="translate(0 40) scale(0.28)">
        <Fort />
      </g>
    ),
    Hero: () => (
      <g>
        <Bunting y={22} drop={24} colours={SAFFRON} />
        <g transform="translate(180 248) scale(1.02)">
          <g className="wm-rise">
            <Fort />
          </g>
        </g>
      </g>
    ),
    absorbs: ["marigold"]
  },
  jasmine: {
    place: "ground",
    Icon: () => (
      <g transform="translate(0 48) scale(0.46)">
        <Spray />
      </g>
    ),
    Hero: () => (
      <g>
        <Bunting y={20} drop={22} colours={PINKS} />
        <g transform="translate(180 268) scale(1.08)">
          <Spray />
        </g>
      </g>
    )
  }
};

export default state;
