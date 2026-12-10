// Position health as a labelled badge with a drawn icon; reasons below it.

import type { HealthReason, HealthStatus } from "vestry-off-chain";

import { t, type MessageKey } from "../i18n";

function Icon({ status }: { status: HealthStatus }) {
  const common = { fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      {status === "Healthy" && <path d="M3 8.5l3.2 3L13 4.5" {...common} />}
      {status === "RecoverySoon" && (
        <>
          <circle cx="8" cy="8" r="5.8" {...common} />
          <path d="M8 4.8V8l2.2 1.6" {...common} />
        </>
      )}
      {status === "Underfunded" && (
        <>
          <path d="M8 2.2L14.2 13H1.8z" {...common} />
          <path d="M8 6.5v3M8 11.3v.1" {...common} />
        </>
      )}
      {status === "Unbacked" && <path d="M4 4l8 8M12 4l-8 8" {...common} />}
    </svg>
  );
}

export function HealthBadge({ status }: { status: HealthStatus }) {
  return (
    <span className={`badge badge--${status}`}>
      <Icon status={status} />
      {t(`health.${status}` as MessageKey)}
    </span>
  );
}

export function HealthReasons({ reasons }: { reasons: HealthReason[] }) {
  if (reasons.length === 0) return null;
  return (
    <ul className="reasons">
      {reasons.map((r) => (
        <li key={r}>{t(`reason.${r}` as MessageKey)}</li>
      ))}
    </ul>
  );
}
