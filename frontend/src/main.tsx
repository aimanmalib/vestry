import "@fontsource-variable/figtree";
import "@fontsource/geist-mono/400.css";
import "@fontsource/geist-mono/500.css";
import "./styles.css";

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { App } from "./App";
import { applyKeylessFallback, config } from "./config";
import { probeProvider } from "./reader";

// A keyed provider that refuses its first read (bad key, wrong network)
// would leave every view empty; read public Koios instead and say so.
if ((await probeProvider(config)) === "refused") applyKeylessFallback();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
