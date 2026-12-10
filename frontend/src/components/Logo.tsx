// The Vestry mark: a linear vesting schedule (locked, unlocking, vested)
// drawn inside a token's square. Colours come from CSS custom properties.

export function LogoMark({ size = 28 }: { size?: number }) {
  return (
    <svg className="logo-mark" width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" focusable="false">
      <rect x="1.5" y="1.5" width="29" height="29" rx="8" fill="var(--ink)" />
      <path d="M7 22.5h5l8-13h5" fill="none" stroke="var(--accent)" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="16" cy="16" r="2.1" fill="var(--paper)" />
    </svg>
  );
}

export function Logo() {
  return (
    <span className="logo">
      <LogoMark />
      <span className="logo-word">Vestry</span>
    </span>
  );
}
