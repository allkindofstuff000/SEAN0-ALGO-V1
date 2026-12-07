import "./school.css";

export type BotMood = "idle" | "think" | "happy" | "sad" | "party" | "sleep";

/** The little SEAN ALGO bot: gold-framed robot with a candlestick chest. Pure SVG + CSS animation. */
export function SeanBot({ mood = "idle", size = 120, title = "SEAN bot", talking = false }: {
  mood?: BotMood; size?: number; title?: string; talking?: boolean;
}) {
  return (
    <svg
      className={`sb-svg sb-mood-${mood}${talking ? " sb-talking" : ""}`}
      width={size}
      height={size}
      viewBox="0 0 120 120"
      role="img"
      aria-label={title}
    >
      <g className="sb-body">
        {/* antenna */}
        <line x1="60" y1="22" x2="60" y2="11" className="sb-gold-stroke" strokeWidth="3" strokeLinecap="round" />
        <circle cx="60" cy="8" r="5" className="sb-gold sb-ball" />
        {/* ears */}
        <rect x="13" y="40" width="9" height="20" rx="3" className="sb-gold" />
        <rect x="98" y="40" width="9" height="20" rx="3" className="sb-gold" />
        {/* head */}
        <rect x="22" y="21" width="76" height="58" rx="18" className="sb-shell" />
        <rect x="31" y="31" width="58" height="38" rx="11" className="sb-screen" />
        <Face mood={mood} talking={talking} />
        {/* neck + body */}
        <rect x="53" y="79" width="14" height="5" rx="2" className="sb-gold" />
        <rect x="35" y="84" width="50" height="30" rx="11" className="sb-shell" />
        {/* chest: three little candles (the SEAN ALGO logo) */}
        <line x1="49" y1="88" x2="49" y2="108" className="sb-wick-up" />
        <rect x="46.5" y="92" width="5" height="11" rx="1" className="sb-up" />
        <line x1="60" y1="91" x2="60" y2="109" className="sb-wick-down" />
        <rect x="57.5" y="95" width="5" height="9" rx="1" className="sb-down" />
        <line x1="71" y1="86" x2="71" y2="106" className="sb-wick-up" />
        <rect x="68.5" y="89" width="5" height="13" rx="1" className="sb-up" />
        {/* arms */}
        {mood === "party" ? (
          <>
            <path d="M35 92 L24 78" className="sb-gold-stroke" strokeWidth="4" strokeLinecap="round" />
            <path d="M85 92 L96 78" className="sb-gold-stroke" strokeWidth="4" strokeLinecap="round" />
          </>
        ) : (
          <>
            <path d="M35 94 L27 104" className="sb-gold-stroke" strokeWidth="4" strokeLinecap="round" />
            <path d="M85 94 L93 104" className="sb-gold-stroke" strokeWidth="4" strokeLinecap="round" />
          </>
        )}
      </g>
      {mood === "party" && (
        <g>
          <Star x={14} y={20} />
          <Star x={104} y={16} />
          <Star x={108} y={72} />
        </g>
      )}
      {mood === "sleep" && (
        <g>
          <text x="96" y="24" className="sb-zz">z</text>
          <text x="104" y="14" className="sb-zz sb-zz2">Z</text>
        </g>
      )}
    </svg>
  );
}

function Face({ mood, talking }: { mood: BotMood; talking?: boolean }) {
  // talking: the screen face with a mouth that opens and closes (CSS), eyes stay friendly
  if (talking && mood !== "sad" && mood !== "sleep") {
    return (
      <g>
        {mood === "happy" || mood === "party" ? (
          <>
            <path d="M40 50 Q46 42 52 50" className="sb-eye-line" />
            <path d="M68 50 Q74 42 80 50" className="sb-eye-line" />
          </>
        ) : (
          <g className="sb-eyes">
            <rect x="41" y="40" width="10" height="12" rx="4" className="sb-eye" />
            <rect x="69" y="40" width="10" height="12" rx="4" className="sb-eye" />
          </g>
        )}
        <circle cx="38" cy="58" r="3" className="sb-cheek" />
        <circle cx="82" cy="58" r="3" className="sb-cheek" />
        <ellipse cx="60" cy="60" rx="8" ry="5" className="sb-mouth-talk" />
      </g>
    );
  }
  switch (mood) {
    case "happy":
    case "party":
      return (
        <g>
          <path d="M40 51 Q46 42 52 51" className="sb-eye-line" />
          <path d="M68 51 Q74 42 80 51" className="sb-eye-line" />
          <circle cx="38" cy="59" r="3.5" className="sb-cheek" />
          <circle cx="82" cy="59" r="3.5" className="sb-cheek" />
          {mood === "party" ? (
            <path d="M49 56 Q60 70 71 56 Z" className="sb-mouth-open" />
          ) : (
            <path d="M50 57 Q60 66 70 57" className="sb-mouth" />
          )}
        </g>
      );
    case "sad":
      return (
        <g>
          <path d="M40 41 L51 44" className="sb-eye-line" strokeWidth="2.5" />
          <path d="M80 41 L69 44" className="sb-eye-line" strokeWidth="2.5" />
          <g className="sb-eyes">
            <rect x="41" y="47" width="9" height="8" rx="3.5" className="sb-eye" />
            <rect x="70" y="47" width="9" height="8" rx="3.5" className="sb-eye" />
          </g>
          <path d="M51 64 Q60 57 69 64" className="sb-mouth" />
        </g>
      );
    case "sleep":
      return (
        <g>
          <path d="M40 50 H52" className="sb-eye-line" />
          <path d="M68 50 H80" className="sb-eye-line" />
          <circle cx="60" cy="61" r="2.6" className="sb-mouth" />
        </g>
      );
    case "think":
      return (
        <g>
          <g className="sb-eyes">
            <rect x="41" y="41" width="10" height="13" rx="4" className="sb-eye" />
            <rect x="70" y="43" width="9" height="10" rx="4" className="sb-eye" />
          </g>
          <path d="M54 61 H67" className="sb-mouth" />
        </g>
      );
    default:
      return (
        <g>
          <g className="sb-eyes">
            <rect x="41" y="41" width="10" height="13" rx="4" className="sb-eye" />
            <rect x="69" y="41" width="10" height="13" rx="4" className="sb-eye" />
          </g>
          <path d="M52 59 Q60 64 68 59" className="sb-mouth" />
        </g>
      );
  }
}

function Star({ x, y }: { x: number; y: number }) {
  return (
    // the CSS twinkle animates transform, so the position lives on the wrapping <g>
    <g transform={`translate(${x} ${y})`}>
      <path className="sb-star" d="M0 -6 L1.8 -1.8 L6 0 L1.8 1.8 L0 6 L-1.8 1.8 L-6 0 L-1.8 -1.8 Z" />
    </g>
  );
}
