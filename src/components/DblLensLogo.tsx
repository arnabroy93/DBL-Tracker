interface DblLensLogoProps {
  variant?: 'dark' | 'light';
  showWordmark?: boolean;
  size?: 'sm' | 'md' | 'lg';
  subtitle?: string;
}

export function DblLensMark({
  className = 'w-9 h-9',
}: {
  className?: string;
}) {
  return (
    <svg
      viewBox="0 0 64 64"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id="dblLensMarkBg" x1="8" y1="6" x2="56" y2="58" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#115E59" />
          <stop offset="55%" stopColor="#0F766E" />
          <stop offset="100%" stopColor="#042F2E" />
        </linearGradient>
        <linearGradient id="dblLensMarkRing" x1="14" y1="14" x2="50" y2="50" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#99F6E4" />
          <stop offset="100%" stopColor="#2DD4BF" />
        </linearGradient>
      </defs>
      <rect width="64" height="64" rx="16" fill="url(#dblLensMarkBg)" />
      <rect
        x="1.5"
        y="1.5"
        width="61"
        height="61"
        rx="14.5"
        stroke="rgba(255,255,255,0.18)"
        strokeWidth="1.5"
      />
      <circle
        cx="32"
        cy="32"
        r="19"
        stroke="url(#dblLensMarkRing)"
        strokeWidth="4"
        strokeDasharray="78 16"
        strokeLinecap="round"
        transform="rotate(-35 32 32)"
      />
      <path
        d="M32 7V11M32 53V57M7 32H11M53 32H57"
        stroke="#5EEAD4"
        strokeWidth="2.5"
        strokeLinecap="round"
        opacity="0.75"
      />
      <circle
        cx="32"
        cy="32"
        r="13"
        fill="rgba(4, 47, 46, 0.72)"
        stroke="rgba(204, 251, 241, 0.35)"
        strokeWidth="1.5"
      />
      <path
        d="M24.5 32.5L29.6 37.6L40.5 26.2"
        stroke="#FBBF24"
        strokeWidth="4.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="44" cy="20" r="2.6" fill="#FBBF24" />
    </svg>
  );
}

export function DblLensLogo({
  variant = 'light',
  showWordmark = true,
  size = 'md',
  subtitle = 'DBL & Task Management · Anudip Foundation',
}: DblLensLogoProps) {
  const isDarkSurface = variant === 'dark';
  const markDimensions =
    size === 'lg' ? 'w-12 h-12' : size === 'sm' ? 'w-9 h-9' : 'w-11 h-11';

  return (
    <div className="inline-flex items-center gap-3 select-none min-w-0">
      <DblLensMark className={`${markDimensions} shrink-0 drop-shadow-xs`} />

      {showWordmark && (
        <div className="min-w-0">
          <div
            className={`font-bold tracking-tight leading-tight truncate ${
              size === 'lg' ? 'text-xl' : size === 'sm' ? 'text-sm' : 'text-base'
            } ${isDarkSurface ? 'text-white' : 'text-slate-900'}`}
          >
            DBL <span className={isDarkSurface ? 'text-teal-300' : 'text-teal-700'}>Lens</span>
          </div>
          {subtitle && (
            <div
              className={`truncate mt-0.5 ${
                size === 'sm' ? 'text-[11px]' : 'text-xs'
              } ${isDarkSurface ? 'text-teal-200/85' : 'text-slate-500'}`}
            >
              {subtitle}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
