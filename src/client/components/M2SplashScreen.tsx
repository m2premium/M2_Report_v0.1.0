import {
  ArrowRight,
  BarChart3,
  ClipboardList,
  ShieldCheck,
  type LucideIcon,
} from 'lucide-react';
import type { CSSProperties } from 'react';

export interface M2SplashCapability {
  icon: LucideIcon;
  title: string;
  summary: string;
}

export interface M2SplashAppConfig {
  appId: string;
  appName: string;
  wordmarkBadge: string;
  ecosystemLabel?: string;
  tagline: string;
  description: string;
  canvasFrom: string;
  canvasTo: string;
  accentPrimary: string;
  accentHover: string;
  accentInk: string;
  surfaceGlow: string;
  icon: LucideIcon;
  capabilities: M2SplashCapability[];
  portalLabel?: string;
  footerNote?: string;
}

export const M2_REPORT_SPLASH_CONFIG: M2SplashAppConfig = {
  appId: 'm2-report',
  appName: 'M2 Report',
  wordmarkBadge: 'M2',
  ecosystemLabel: 'M2 Ecosystem',
  tagline: 'Unified Data Intelligence',
  description:
    'Validate records accurately, collect structured field data with GPS and timestamps, and turn submissions into clear executive reports.',
  canvasFrom: '#050C18',
  canvasTo: '#0B1D36',
  accentPrimary: '#2563EB',
  accentHover: '#1D4ED8',
  accentInk: '#FFFFFF',
  surfaceGlow: 'rgba(37, 99, 235, 0.42)',
  icon: BarChart3,
  capabilities: [
    {
      icon: ShieldCheck,
      title: 'Validation',
      summary: 'Verify bank details and bulk spreadsheets with instant error highlighting.',
    },
    {
      icon: ClipboardList,
      title: 'Collect',
      summary: 'Capture structured forms with GPS coordinates, date, and trusted timestamps.',
    },
    {
      icon: BarChart3,
      title: 'Analysis',
      summary: 'Transform organization submissions into pivots, charts, and ready exports.',
    },
  ],
  portalLabel: 'ENTER PORTAL',
  footerNote: 'M2 Report · Organization Reporting Platform',
};

interface M2SplashScreenProps {
  config: M2SplashAppConfig;
  onEnterPortal: () => void;
}

/**
 * Universal Splash Screen Engine for the M2 Ecosystem.
 * Each M2 app passes its own identity, colors, icon, description, and capabilities
 * without sharing or merging authentication portals.
 */
export function M2SplashScreen({ config, onEnterPortal }: M2SplashScreenProps) {
  const BrandIcon = config.icon;
  const portalLabel = config.portalLabel ?? 'ENTER PORTAL';

  const cssVars = {
    '--m2-splash-accent': config.accentPrimary,
    '--m2-splash-accent-hover': config.accentHover,
    '--m2-splash-accent-ink': config.accentInk,
    '--m2-splash-glow': config.surfaceGlow,
    backgroundImage: `linear-gradient(155deg, ${config.canvasFrom} 0%, ${config.canvasTo} 100%)`,
  } as CSSProperties;

  return (
    <div
      data-m2-splash={config.appId}
      style={cssVars}
      className="relative min-h-dvh w-full overflow-x-clip text-white flex flex-col justify-between px-5 sm:px-8 lg:px-12 py-6 sm:py-9 font-sans antialiased"
    >
      {/* Subtle atmospheric glow & crisp geometric horizon arcs */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 overflow-hidden"
      >
        <div
          className="absolute -top-32 left-1/2 -translate-x-1/2 w-[min(92vw,760px)] h-[420px] rounded-full blur-3xl opacity-45"
          style={{
            background: `radial-gradient(circle, ${config.surfaceGlow} 0%, transparent 72%)`,
          }}
        />
        <svg
          className="absolute inset-x-0 top-0 w-full h-full opacity-[0.07]"
          viewBox="0 0 1440 900"
          preserveAspectRatio="xMidYMid slice"
          fill="none"
        >
          <circle cx="720" cy="180" r="300" stroke="#E2E8F0" strokeWidth="1" />
          <circle cx="720" cy="180" r="460" stroke="#E2E8F0" strokeWidth="1" />
          <circle cx="720" cy="180" r="640" stroke="#E2E8F0" strokeWidth="1" />
          <line x1="0" y1="680" x2="1440" y2="680" stroke="#E2E8F0" strokeWidth="1" />
        </svg>
      </div>

      {/* Top minimal wordmark row */}
      <header className="relative z-10 max-w-6xl w-full mx-auto flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div
            className="w-9 h-9 rounded-xl flex items-center justify-center font-bold text-sm tracking-tight text-white border border-white/20"
            style={{ backgroundColor: config.accentPrimary }}
          >
            {config.wordmarkBadge}
          </div>
          <span className="text-sm font-semibold tracking-wide text-slate-100">
            {config.appName}
          </span>
        </div>

        <span className="text-[11px] font-semibold uppercase tracking-[0.22em] text-slate-300/80">
          {config.ecosystemLabel ?? 'M2 Ecosystem'}
        </span>
      </header>

      {/* Center hero focus */}
      <main className="relative z-10 flex-1 flex flex-col items-center justify-center text-center max-w-3xl w-full mx-auto py-10 sm:py-14 m2-splash-enter">
        <div
          className="mb-7 sm:mb-8 w-20 h-20 sm:w-24 sm:h-24 rounded-3xl flex items-center justify-center border border-white/20 shadow-2xl"
          style={{
            background: `linear-gradient(145deg, ${config.accentPrimary}, ${config.canvasTo})`,
            boxShadow: `0 22px 60px -18px ${config.surfaceGlow}`,
          }}
        >
          <BrandIcon className="w-9 h-9 sm:w-11 sm:h-11 text-white" aria-hidden="true" />
        </div>

        <p className="text-[11px] sm:text-xs font-semibold uppercase tracking-[0.28em] text-slate-300/90 mb-3">
          {config.tagline}
        </p>

        <h1 className="text-[clamp(2.5rem,6vw,4.5rem)] font-bold tracking-[-0.03em] leading-[1.06] text-white [text-wrap:balance] mb-4 sm:mb-5">
          {config.appName}
        </h1>

        <p className="max-w-xl text-[clamp(0.95rem,1.5vw,1.125rem)] leading-relaxed text-slate-300 [text-wrap:pretty] mb-9 sm:mb-11">
          {config.description}
        </p>

        <button
          type="button"
          data-splash-cta="true"
          onClick={onEnterPortal}
          className="group min-h-[54px] px-9 sm:px-11 py-3.5 rounded-2xl text-sm sm:text-base font-bold tracking-[0.12em] uppercase inline-flex items-center justify-center gap-3 cursor-pointer transition-all duration-200 active:scale-[0.99]"
        >
          <span>{portalLabel}</span>
          <ArrowRight
            className="w-4 h-4 sm:w-5 sm:h-5 transition-transform duration-200 group-hover:translate-x-1"
            aria-hidden="true"
          />
        </button>
      </main>

      {/* Hairline-divided capability strip + minimal footer */}
      <footer className="relative z-10 max-w-5xl w-full mx-auto space-y-6">
        <div className="border-t border-white/12 pt-6 grid grid-cols-1 sm:grid-cols-3 gap-6 sm:gap-0 sm:divide-x sm:divide-white/12">
          {config.capabilities.map((cap) => {
            const CapIcon = cap.icon;
            return (
              <div
                key={cap.title}
                className="flex flex-col items-start sm:items-center sm:text-center sm:px-6 gap-2"
              >
                <div className="flex items-center gap-2 text-white">
                  <CapIcon
                    className="w-4 h-4 shrink-0"
                    style={{ color: '#93C5FD' }}
                    aria-hidden="true"
                  />
                  <h2 className="text-sm font-semibold tracking-wide text-white">
                    {cap.title}
                  </h2>
                </div>
                <p className="text-xs sm:text-[13px] leading-relaxed text-slate-300/85 max-w-xs">
                  {cap.summary}
                </p>
              </div>
            );
          })}
        </div>

        {config.footerNote ? (
          <p className="text-center text-[11px] font-medium tracking-wider text-slate-400/80">
            {config.footerNote}
          </p>
        ) : null}
      </footer>
    </div>
  );
}
