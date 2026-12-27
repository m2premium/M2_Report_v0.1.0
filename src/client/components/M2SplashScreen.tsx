import {
  ArrowRight,
  BarChart3,
  ClipboardList,
  ShieldCheck,
  type LucideIcon,
} from 'lucide-react';
import splashHeroBg from '../../assets/images/m2_splash_hero_bg_1798399112477.jpg';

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
    'A unified platform for data validation, field collection, GPS tracking, and executive reporting.',
  canvasFrom: '#040B1A',
  canvasTo: '#0A1E3D',
  accentPrimary: '#1D63FF',
  accentHover: '#1552DB',
  accentInk: '#FFFFFF',
  surfaceGlow: 'rgba(29, 99, 255, 0.55)',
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
  portalLabel: 'Enter Portal',
  footerNote: 'M2 Report · Organization Reporting Platform',
};

interface M2SplashScreenProps {
  config: M2SplashAppConfig;
  onEnterPortal: () => void;
}

/**
 * M2 Report Splash / Loading Screen.
 * Mirrors the editorial hero style while keeping interactive controls crisp,
 * tinted by the active global M2 app skin, and strictly gating login behind
 * the Enter Portal button.
 */
export function M2SplashScreen({ config, onEnterPortal }: M2SplashScreenProps) {
  const portalLabel = config.portalLabel ?? 'Enter Portal';

  return (
    <div
      data-m2-splash={config.appId}
      className="relative min-h-dvh w-full overflow-hidden flex flex-col justify-end items-center bg-[#061124] font-sans antialiased select-none"
    >
      {/* Full-bleed editorial portrait & analytics monitor background */}
      <img
        src={splashHeroBg}
        alt=""
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 w-full h-full object-cover object-top"
      />

      {/* Smooth dark navy vignette blending the portrait seamlessly into the foreground UI */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0"
        style={{
          background:
            'linear-gradient(180deg, rgba(5, 14, 34, 0.12) 0%, rgba(5, 14, 34, 0.18) 32%, rgba(7, 20, 48, 0.72) 56%, rgba(6, 17, 38, 0.94) 76%, rgba(4, 11, 26, 0.99) 100%)',
        }}
      />

      {/* Subtle skin-matched radial glow behind the center icon badge */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute bottom-[22%] left-1/2 -translate-x-1/2 w-[min(92vw,480px)] h-[300px] rounded-full blur-3xl opacity-55"
        style={{
          background:
            'radial-gradient(circle, var(--m2-accent-glow, rgba(34, 197, 255, 0.45)) 0%, transparent 72%)',
        }}
      />

      {/* Centered lower foreground lockup matching the reference design */}
      <main className="relative z-10 w-full max-w-md mx-auto px-6 pb-[max(2.75rem,calc(env(safe-area-inset-bottom)+2rem))] pt-28 flex flex-col items-center text-center m2-splash-enter">
        {/* Rounded-square M2 Report emblem with analytics chart glyph */}
        <div
          className="mb-5 w-[96px] h-[96px] sm:w-[106px] sm:h-[106px] rounded-[1.7rem] flex flex-col items-center justify-center gap-1 border-[1.5px] border-sky-300/60"
          style={{
            backgroundImage:
              'var(--m2-grad-primary, linear-gradient(160deg, #1E6BFF 0%, #06319A 100%))',
            backgroundColor: 'var(--m2-accent, #1D63FF)',
            boxShadow:
              '0 18px 46px -8px var(--m2-accent-glow, rgba(29, 99, 255, 0.72)), inset 0 1px 0 rgba(255,255,255,0.45)',
          }}
        >
          <BarChart3
            className="w-8 h-8 sm:w-9 sm:h-9 text-white"
            strokeWidth={2.4}
            aria-hidden="true"
          />
          <span
            className="text-xl sm:text-[1.4rem] font-extrabold tracking-tight leading-none text-white"
            style={{ color: 'var(--m2-btn-text, #FFFFFF)' }}
          >
            {config.wordmarkBadge}
          </span>
        </div>

        {/* Hero Heading: "Welcome to" / "M2 Report" */}
        <h1 className="flex flex-col items-center leading-[1.06] tracking-[-0.02em] mb-2">
          <span className="text-[clamp(2rem,8.5vw,2.75rem)] font-bold text-white drop-shadow-[0_2px_10px_rgba(0,0,0,0.45)]">
            Welcome to
          </span>
          <span className="m2-splash-hero-accent text-[clamp(2.25rem,10vw,3.15rem)] font-extrabold drop-shadow-[0_2px_14px_rgba(0,0,0,0.45)]">
            {config.appName}
          </span>
        </h1>

        {/* Curved glowing wave accent underline */}
        <svg
          aria-hidden="true"
          viewBox="0 0 280 28"
          className="w-56 sm:w-64 h-6 mb-7 sm:mb-8 overflow-visible"
          fill="none"
        >
          <defs>
            <linearGradient id="m2HeroSwoosh" x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" stopColor="var(--m2-accent, #22D3EE)" stopOpacity="0" />
              <stop offset="28%" stopColor="var(--m2-accent, #22D3EE)" stopOpacity="0.9" />
              <stop offset="68%" stopColor="#3B82F6" stopOpacity="0.95" />
              <stop offset="100%" stopColor="#3B82F6" stopOpacity="0" />
            </linearGradient>
          </defs>
          <path
            d="M8,18 C75,24 140,2 272,16"
            stroke="url(#m2HeroSwoosh)"
            strokeWidth="3.2"
            strokeLinecap="round"
          />
          <path
            d="M36,20 C96,26 155,8 250,15"
            stroke="#67E8F9"
            strokeWidth="1.2"
            strokeLinecap="round"
            opacity="0.7"
          />
        </svg>

        {/* Sleek horizontal glowing loading bar */}
        <div
          aria-hidden="true"
          className="relative w-56 sm:w-64 h-[6px] rounded-full overflow-hidden mb-8 sm:mb-9 bg-slate-200/80 shadow-[0_2px_10px_rgba(0,0,0,0.35)]"
        >
          <div className="m2-splash-bar h-full rounded-full" />
        </div>

        {/* Pill-rounded Enter Portal CTA button */}
        <button
          type="button"
          data-splash-cta="true"
          onClick={onEnterPortal}
          className="group min-h-[54px] min-w-[218px] px-9 py-3 rounded-full text-base sm:text-lg font-bold tracking-wide inline-flex items-center justify-center gap-3 cursor-pointer transition-all duration-200 active:scale-[0.98]"
        >
          <span>{portalLabel}</span>
          <ArrowRight
            className="w-5 h-5 transition-transform duration-200 group-hover:translate-x-1"
            aria-hidden="true"
          />
        </button>
      </main>
    </div>
  );
}
