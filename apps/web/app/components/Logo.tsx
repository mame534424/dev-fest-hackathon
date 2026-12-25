// The Nujum mark: "nujum" means stars. A large star with a small star and constellation lines,
// on a violet rounded square. The same drawing is in app/icon.svg and public/brand/.

export function LogoMark({ size = 32, className = "", twinkle = false }: { size?: number; className?: string; twinkle?: boolean }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" className={className} aria-hidden="true" focusable="false">
      <rect width="64" height="64" rx="18" fill="var(--app-accent, #5433eb)" />
      <path d="M29 15C30.7 27.3 35.7 32.3 48 34C35.7 35.7 30.7 40.7 29 53C27.3 40.7 22.3 35.7 10 34C22.3 32.3 27.3 27.3 29 15Z" fill="#fff" />
      <path
        d="M48 8.5C48.6 13 49.9 14.4 54.5 15C49.9 15.6 48.6 17 48 21.5C47.4 17 46.1 15.6 41.5 15C46.1 14.4 47.4 13 48 8.5Z"
        fill="#fff"
        className={twinkle ? "animate-twinkle" : undefined}
      />
      <path d="M44 19L38.5 24.5" stroke="#fff" strokeWidth="1.6" strokeLinecap="round" opacity=".7" />
      <circle cx="37.3" cy="25.7" r="1.9" fill="#fff" opacity=".9" />
      <circle cx="50" cy="47" r="2.2" fill="#fff" opacity=".55" className={twinkle ? "animate-twinkle" : undefined} style={{ animationDelay: "1.3s" }} />
      <path d="M41.5 41.5L48.4 45.6" stroke="#fff" strokeWidth="1.6" strokeLinecap="round" opacity=".45" />
    </svg>
  );
}

/** "Nujum." with the violet dot, as in the header. */
export function Wordmark({ name }: { name: string }) {
  return (
    <span className="tracking-title text-[17px] leading-none font-semibold">
      {name}
      <span className="text-accent">.</span>
    </span>
  );
}
