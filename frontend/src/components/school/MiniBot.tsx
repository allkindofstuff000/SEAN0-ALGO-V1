import { motion } from "framer-motion";

// Copied from the owner's Replit mock-up (2026-12-14): the small SEAN robot on the current level of the map.
/** Small SEAN robot mascot shown on the current level of the map. */
export function MiniBot({ size = 40 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 48 48"
      aria-label="SEAN bot"
      className="drop-shadow-[0_4px_10px_rgba(0,0,0,0.6)]"
    >
      {/* Antenna */}
      <line x1="24" y1="4" x2="24" y2="10" stroke="#F7A600" strokeWidth="2" strokeLinecap="round" />
      <motion.circle
        cx="24"
        cy="4"
        r="2.6"
        fill="#FFD166"
        animate={{ opacity: [1, 0.35, 1] }}
        transition={{ duration: 1.2, repeat: Infinity }}
      />
      {/* Ears */}
      <rect x="4" y="18" width="5" height="10" rx="2" fill="#F7A600" />
      <rect x="39" y="18" width="5" height="10" rx="2" fill="#F7A600" />
      {/* Head */}
      <rect x="8" y="10" width="32" height="26" rx="9" fill="#2A3142" stroke="#F7A600" strokeWidth="2" />
      {/* Visor */}
      <rect x="12" y="15" width="24" height="15" rx="6" fill="#0B0E11" />
      {/* Eyes (blink) */}
      <motion.g
        style={{ originY: "21px" }}
        animate={{ scaleY: [1, 1, 0.1, 1] }}
        transition={{ duration: 3.2, repeat: Infinity, times: [0, 0.9, 0.95, 1] }}
      >
        <rect x="16.5" y="18.5" width="4" height="5" rx="2" fill="#38E1FF" />
        <rect x="27.5" y="18.5" width="4" height="5" rx="2" fill="#38E1FF" />
      </motion.g>
      {/* Smile */}
      <path d="M19 26 Q24 29.5 29 26" fill="none" stroke="#38E1FF" strokeWidth="1.8" strokeLinecap="round" />
      {/* Body / chest candles */}
      <rect x="14" y="36" width="20" height="9" rx="3" fill="#2A3142" stroke="#F7A600" strokeWidth="1.5" />
      <rect x="18" y="38.5" width="2.2" height="4.5" rx="0.6" fill="#0ECB81" />
      <rect x="22.9" y="37.5" width="2.2" height="5.5" rx="0.6" fill="#F6465D" />
      <rect x="27.8" y="38" width="2.2" height="5" rx="0.6" fill="#0ECB81" />
    </svg>
  );
}
