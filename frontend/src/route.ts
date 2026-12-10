// Hash routes, so the static build works from any host path without rewrites.

import { useEffect, useState } from "react";

export type Route = "market" | "positions";

export function routeOf(hash: string): Route {
  return hash.replace(/^#\/?/, "") === "positions" ? "positions" : "market";
}

export const hrefOf = (r: Route) => (r === "market" ? "#/" : "#/positions");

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
