// Hash routes, so the static build works from any host path without rewrites.

import { useEffect, useState } from "react";

export const ROUTES = ["market", "positions", "create", "campaign", "security"] as const;
export type Route = (typeof ROUTES)[number];

export function routeOf(hash: string): Route {
  const r = hash.replace(/^#\/?/, "");
  return (ROUTES as readonly string[]).includes(r) ? (r as Route) : "market";
}

export const hrefOf = (r: Route) => (r === "market" ? "#/" : `#/${r}`);

export function useRoute(): Route {
  const [r, setR] = useState<Route>(() => routeOf(window.location.hash));
  useEffect(() => {
    const on = () => {
      setR(routeOf(window.location.hash));
      window.scrollTo(0, 0);
    };
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return r;
}
