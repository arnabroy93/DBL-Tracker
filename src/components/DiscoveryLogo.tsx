import React from 'react';

interface DiscoveryLogoProps {
  variant?: 'dark' | 'light';
  showWordmark?: boolean;
  size?: 'sm' | 'md' | 'lg';
}

export function DiscoveryLogo({
  variant = 'light',
  showWordmark = true,
  size = 'md',
}: DiscoveryLogoProps) {
  const isDarkSurface = variant === 'dark';
  const iconDimensions =
    size === 'lg' ? 'w-12 h-12' : size === 'sm' ? 'w-9 h-9' : 'w-11 h-11';

  return (
    <div className="inline-flex items-center gap-3.5 select-none">
      <div
        className={`${iconDimensions} rounded-xl flex items-center justify-center shrink-0 ${
          isDarkSurface
            ? 'bg-white/10 border border-white/15 backdrop-blur-sm'
            : 'bg-teal-950 border border-teal-800/40'
        }`}
      >
        <svg
          viewBox="0 0 48 48"
          fill="none"
          xmlns="http://www.w3.org/2000/svg"
          className="w-7 h-7"
          aria-hidden="true"
        >
          {/* Discovery orbital arc */}
          <path
            d="M9.5 21C11.2 12.6 18.6 6.8 27.2 7.5C33.8 8 39.2 12.4 41.2 18.3"
            stroke="#5EEAD4"
            strokeWidth="2"
            strokeLinecap="round"
            strokeDasharray="3 3.5"
          />
          {/* Open book left & right pages symbolizing learning */}
          <path
            d="M8.5 34.5V19.5C8.5 18.4 9.5 17.6 10.6 17.9C15.1 19.1 19.6 20.9 24 23.8V39.2C19.5 36.7 14.9 35.3 9.9 35.6C9.1 35.7 8.5 35.2 8.5 34.5Z"
            fill="rgba(20, 184, 166, 0.25)"
            stroke="#CCFBF1"
            strokeWidth="2"
            strokeLinejoin="round"
          />
          <path
            d="M39.5 34.5V19.5C39.5 18.4 38.5 17.6 37.4 17.9C32.9 19.1 28.4 20.9 24 23.8V39.2C28.5 36.7 33.1 35.3 38.1 35.6C38.9 35.7 39.5 35.2 39.5 34.5Z"
            fill="rgba(94, 234, 212, 0.16)"
            stroke="#CCFBF1"
            strokeWidth="2"
            strokeLinejoin="round"
          />
          {/* Rising discovery compass spire & star spark */}
          <path
            d="M24 23.5V11.5"
            stroke="#FBBF24"
            strokeWidth="2.2"
            strokeLinecap="round"
          />
          <path
            d="M24 7.5L25.7 11.3L29.5 13L25.7 14.7L24 18.5L22.3 14.7L18.5 13L22.3 11.3L24 7.5Z"
            fill="#FBBF24"
          />
        </svg>
      </div>

      {showWordmark && (
        <div className="min-w-0">
          <div
            className={`font-bold tracking-tight leading-tight ${
              size === 'lg' ? 'text-lg' : 'text-base'
            } ${isDarkSurface ? 'text-white' : 'text-slate-900'}`}
          >
            Discovery-Based Learning
          </div>
          <div
            className={`text-xs mt-0.5 tracking-normal ${
              isDarkSurface ? 'text-teal-200/85' : 'text-slate-500'
            }`}
          >
            DBL Tracker · Anudip Foundation
          </div>
        </div>
      )}
    </div>
  );
}
