// Empty, error and loading states shared by the views.

import type { ReactNode } from "react";

import { t } from "../i18n";

export function Notice({ title, body, action }: { title: string; body: string; action?: ReactNode }) {
  return (
    <div className="notice" role="status">
      <h3>{title}</h3>
      <p>{body}</p>
      {action}
    </div>
  );
}

export function LoadError({ provider, message, retry }: { provider: string; message: string; retry: () => void }) {
  return (
    <div className="notice notice--error" role="alert">
      <h3>{t("load.error", { provider })}</h3>
      <p className="mono small">{message}</p>
      <button type="button" className="btn btn--ghost" onClick={retry}>
        {t("load.retry")}
      </button>
    </div>
  );
}

export function Reading() {
  return (
    <p className="reading" role="status">
      <span className="reading-dot" aria-hidden="true" />
      {t("load.reading")}
    </p>
  );
}
