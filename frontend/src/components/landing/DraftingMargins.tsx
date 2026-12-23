/** 将刻度合成一条路径，避免让每根短线各占一个动画节点。 */
function graduations(count: number, radius: number, step: number) {
  return Array.from({ length: count }, (_, index) => {
    const angle = (index * step * Math.PI) / 180;
    const point = (r: number) => `${(r * Math.cos(angle)).toFixed(2)} ${(r * Math.sin(angle)).toFixed(2)}`;
    const tick = index % 5 === 0 ? 10 : 4;
    return `M${point(radius)}L${point(radius - tick)}`;
  }).join("");
}

const circleTicks = graduations(100, 100, 3.6);
const angleTicks = graduations(61, 83, -3);
const rulerTicks = Array.from({ length: 17 }, (_, i) => `M${i * 4 - 32} 1v${i % 4 ? 4 : 8}`).join("");

/** 直尺与三角板共用一支绘图笔，笔尖 (0, 0) 是沿边滑动与转向的支点。 */
function EdgeTool({ square = false }: { square?: boolean }) {
  return (
    <g data-tool="" strokeLinejoin="round">
      {square ? (
        <path className="instrument" fillRule="evenodd" d="M-38 0H38L-38 52ZM-25 14H-4L-25 29Z" />
      ) : (
        <rect className="instrument" x="-39" width="78" height="16" rx="2" />
      )}
      <path d={rulerTicks} strokeWidth="1.1" />
      <g transform="rotate(24)">
        <path className="pencil" d="M0 0L-4 -10V-39H4V-10Z" />
        <path d="M-4 -10H4M-4 -33H4M0 -12V-31" stroke="var(--bg)" strokeWidth="1.4" />
      </g>
    </g>
  );
}

function CompassStudy() {
  return (
    <svg className="study study-left" data-study="compass" viewBox="0 0 240 240">
      <g transform="translate(120 120)">
        <g data-guide="">
          <path d="M-115 0H115M0 -115V115" />
          <circle r="64" strokeDasharray="3 5" />
          <path d={circleTicks} />
        </g>
        <circle data-trace="" pathLength="1" r="82" />
        <g data-detail="">
          <path className="wash" d="M0 0L41 -71A82 82 0 0 1 82 0Z" />
          <path d="M-41 71L41 -71M-71 -41L71 41" strokeDasharray="7 5" />
          <path className="accent-stroke" d="M0 0L41 -71M14 -24.25A28 28 0 0 1 28 0" />
          <circle className="pin" cx="41" cy="-71" r="3" />
          <circle className="pin" r="3" />
          <path d="M0 91A91 91 0 0 1 -91 0" strokeWidth="4" />
        </g>
        {/* 针脚在圆心，铅芯在 (82, 0)，两条腿始终保持同一开度。 */}
        <g data-tool="" strokeLinejoin="round">
          <path className="instrument" d="M37 -79H45V-101H37ZM0 0L3 -15L37 -82L45 -77L9 -11ZM82 0L73 -11L37 -77L45 -82L79 -15Z" />
          <path d="M13 -36H69M38 -42V-30M44 -42V-30" strokeWidth="2.6" />
          <circle className="instrument" cx="41" cy="-79" r="10" />
          <circle className="pin" cx="41" cy="-79" r="4" />
          <path className="pencil" d="M82 0L72 -12L64 -29L72 -33L80 -16Z" />
        </g>
      </g>
    </svg>
  );
}

function ProjectionStudy() {
  return (
    <svg className="study study-right" data-study="ruler" viewBox="0 0 240 240">
      <g data-guide="">
        <path d="M120 6V234M21 63L219 177M21 177L219 63" strokeDasharray="7 5" />
        <circle cx="120" cy="120" r="90" strokeDasharray="2 5" />
        <path d="M30 75H54M42 63V87M186 165H210M198 153V177" />
      </g>
      <polygon data-trace="" pathLength="1" points="120,30 198,75 198,165 120,210 42,165 42,75" />
      <g data-detail="">
        <path className="wash" d="M42 75L120 120L198 75L120 30Z" />
        <path d="M42 75L120 120L198 75M120 120V210" />
        <path d="M42 165L120 120L198 165M120 120V30" strokeDasharray="4 5" />
        <path className="accent-stroke" d="M81 98V143L120 165L159 143V98L120 75Z" />
        <circle className="pin" cx="120" cy="120" r="3.5" />
      </g>
      <EdgeTool />
    </svg>
  );
}

function TriangleStudy() {
  return (
    <svg className="study study-left study-low" data-study="square" viewBox="0 0 240 240">
      <g data-guide="">
        <path d="M48 18V220M17 192H223M30 30L210 210M48 192L140 100" strokeDasharray="5 4" />
        <path d="M48 206H192M45 209L51 203M189 209L195 203" />
      </g>
      <polygon data-trace="" pathLength="1" points="48,192 48,48 192,192" />
      <g data-detail="">
        <path className="wash" d="M48 48L120 120L48 192Z" />
        <circle cx="90.18" cy="149.82" r="42.18" />
        <path d="M48 176H64V192M48 192L120 120M112 112L104 120L112 128" />
        <path className="accent-stroke" d="M48 150H90V192M48 48L90 150L192 192" strokeDasharray="4 4" />
        <circle className="pin" cx="90.18" cy="149.82" r="3" />
      </g>
      <EdgeTool square />
    </svg>
  );
}

function AngleStudy() {
  return (
    <svg className="study study-right study-low" data-study="protractor" viewBox="0 0 240 240">
      <g transform="translate(120 150)">
        <g data-guide="">
          <path d="M-111 0H111M0 22V-106M-74 -74L0 0L74 -74" strokeDasharray="6 5" />
          <path d="M-88 0V17H88V0M-64 0A64 64 0 0 1 64 0Z" />
          <path d={angleTicks} />
        </g>
        <path data-trace="" pathLength="1" d="M-88 0A88 88 0 0 1 88 0" />
        <g data-detail="">
          <path d="M-42 0A42 42 0 0 1 42 0M-98 28H98M-88 23V33M88 23V33" />
          <g data-needle="">
            <path className="accent-stroke" d="M-12 0H99" />
            <circle className="pin" cx="88" r="3.5" />
          </g>
          <circle className="pin" r="4" />
        </g>
        <g data-tool="">
          <path className="instrument" d="M-10 -5H88V5H-10Z" />
          <path transform="translate(43 -4)" d={rulerTicks} strokeWidth="1" />
          <circle className="instrument" r="8" />
          <circle className="pin" r="3" />
          <circle className="pencil" cx="88" r="4" />
        </g>
      </g>
    </svg>
  );
}

export default function DraftingMargins() {
  return (
    <div className="drafting" aria-hidden="true">
      <CompassStudy />
      <ProjectionStudy />
      <TriangleStudy />
      <AngleStudy />
    </div>
  );
}
