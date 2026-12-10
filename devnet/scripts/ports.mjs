// Ports of the local Yaci DevKit endpoints this component talks to.
//
// Defaults are Yaci's own (indexer 8080, admin API 10000). A machine where
// those ports are taken can move them in Yaci's user override file,
// ~/.yaci-cli/devkit.properties (`yaci.store.port=…`, `server.port=…`), which
// yaci-devkit itself reads. The env vars YACI_STORE_PORT / YACI_ADMIN_PORT win
// over both.
//
//   node scripts/ports.mjs --sh   → prints STORE_PORT=… ADMIN_PORT=… for `eval`
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export function readProperties(path) {
  if (!existsSync(path)) return {};
  const props = {};
  for (const raw of readFileSync(path, "utf-8").split("\n")) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#") || line.startsWith("!")) continue;
    const match = /^([^=:\s]+)\s*[=:]\s*(.*)$/.exec(line);
    if (match) props[match[1]] = match[2].trim();
  }
  return props;
}

function port(value, fallback) {
  const n = Number.parseInt(String(value ?? ""), 10);
  return Number.isInteger(n) && n > 0 && n < 65536 ? n : fallback;
}

export function yaciPorts(
  env = process.env,
  propsPath = join(homedir(), ".yaci-cli", "devkit.properties"),
) {
  const props = readProperties(propsPath);
  return {
    store: port(env.YACI_STORE_PORT, port(props["yaci.store.port"], 8080)),
    admin: port(env.YACI_ADMIN_PORT, port(props["server.port"], 10000)),
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url) && process.argv.includes("--sh")) {
  const { store, admin } = yaciPorts();
  console.log(`STORE_PORT=${store}\nADMIN_PORT=${admin}`);
}
