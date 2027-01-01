/** The spinning wheel, the book and the gear. */
import { at, polar, range, starPath, type MotifSet } from "../kit";

/** A charkha, side on: the large wheel, the spindle and the thread between them. */
function Wheel() {
  return (
    <g>
      <path d="M-116 0h232v-14h-232z" fill="#8a5a2b" />
      <path d="M-100-14h8v14h-8zM92-14h8v14h-8z" fill="#6b431f" />
      <path d="M-46-14v-66h12v66zM74-14v-42h10v42z" fill="#8a5a2b" />
      <g transform="translate(-40 -78)">
        <g className="wm-turn">
          <circle r="54" fill="none" stroke="#c98f4e" strokeWidth="8" />
          {range(8).map((i) => {
            const [x, y] = polar(0, 0, 54, i * 45);
            return <path key={i} d={`M0 0L${x} ${y}`} stroke="#c98f4e" strokeWidth="4" />;
          })}
        </g>
        <circle r="9" fill="#6b431f" />
      </g>
      <path d="M-40-132L79-62M-40-24L79-52" stroke="#f3ead8" strokeWidth="1.500" />
      <circle cx="79" cy="-57" r="9" fill="#6b431f" />
      <path d="M62-57h40" stroke="#cfd6e0" strokeWidth="3" strokeLinecap="round" />
      <ellipse cx="92" cy="-57" rx="8" ry="6" fill="#fffaf0" />
    </g>
  );
}

function Book() {
  return (
    <g>
      <path d="M0-58q-34-20-76-6v60q42-14 76 6 34-20 76-6v-60q-42-14-76 6z" fill="#fffaf0" />
      <path d="M-84-58v64q46-12 84 10 38-22 84-10v-64h-8v60q-42-14-76 6-34-20-76-6v-60z" fill="#3f6fd8" />
      <path d="M0-58V0" stroke="#c9bfa8" strokeWidth="3" />
      {range(4).map((i) => (
        <path key={i} d={`M-62 ${-48 + i * 12}q26-8 50 4M12 ${-44 + i * 12}q24-12 50-4`} stroke="#9aa6bd" strokeWidth="3" fill="none" strokeLinecap="round" />
      ))}
    </g>
  );
}

function Gear({ r, fill }: Readonly<{ r: number; fill: string }>) {
  return (
    <g>
      <path d={starPath(0, 0, r * 1.18, 10, 0.84)} fill={fill} stroke={fill} strokeWidth={r * 0.16} strokeLinejoin="round" />
      <circle r={r * 0.86} fill={fill} />
      <circle r={r * 0.34} fill="#000" opacity="0.3" />
    </g>
  );
}

const civic: MotifSet = {
  "spinning-wheel": {
    place: "ground",
    Icon: () => (
      <g transform="translate(0 46) scale(0.42)">
        <Wheel />
      </g>
    ),
    Hero: () => (
      <g transform="translate(178 246) scale(1.28)">
        <Wheel />
      </g>
    )
  },
  book: {
    place: "ground",
    Icon: () => (
      <g transform="translate(0 40) scale(0.58)">
        <Book />
      </g>
    ),
    Hero: () => (
      <g transform="translate(180 228) scale(1.7)">
        <g className="wm-rise">
          <Book />
        </g>
        <path className="wm-pop" style={at(1)} d={starPath(0, -92, 9, 4, 0.3)} fill="#ffe08a" />
      </g>
    )
  },
  gear: {
    place: "sky",
    Icon: () => (
      <g className="wm-pop">
        <Gear r={28} fill="#ffc233" />
      </g>
    ),
    Hero: () => (
      <g>
        <g transform="translate(146 140)">
          <g className="wm-turn">
            <Gear r={72} fill="#ffc233" />
          </g>
        </g>
        <g transform="translate(256 206)">
          <g className="wm-turn-back">
            <Gear r={40} fill="#ff6a3d" />
          </g>
        </g>
        <g transform="translate(264 82)">
          <g className="wm-turn-back">
            <Gear r={28} fill="#34c6c0" />
          </g>
        </g>
      </g>
    )
  }
};

export default civic;
