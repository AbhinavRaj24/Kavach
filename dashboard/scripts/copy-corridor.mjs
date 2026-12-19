// Use Part A's real corridor (shared/corridor/yamuna.geojson) when it exists,
// so the dashboard's chainage matches the warning network's.
import { copyFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const shared = join(here, "..", "..", "shared", "corridor", "yamuna.geojson");
const target = join(here, "..", "public", "corridor.geojson");

if (existsSync(shared)) {
  copyFileSync(shared, target);
  console.log("corridor: using shared/corridor/yamuna.geojson from Part A");
} else {
  console.log("corridor: shared/corridor/yamuna.geojson not found; using the approximate mock line");
}
