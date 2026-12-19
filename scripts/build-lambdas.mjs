// Bundle every Lambda in <part>/src/functions/<name>/index.ts to <part>/dist/<name>/index.mjs.
// Usage (from a part's folder): node ../scripts/build-lambdas.mjs
import { build } from "esbuild";
import { readdirSync, existsSync, rmSync } from "node:fs";
import { join } from "node:path";

const root = process.cwd();
const fnDir = join(root, "src", "functions");
if (!existsSync(fnDir)) {
  console.log("no src/functions, nothing to build");
  process.exit(0);
}
rmSync(join(root, "dist"), { recursive: true, force: true });

const names = readdirSync(fnDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
await Promise.all(
  names.map((name) =>
    build({
      entryPoints: [join(fnDir, name, "index.ts")],
      outfile: join(root, "dist", name, "index.mjs"),
      bundle: true,
      platform: "node",
      target: "node22",
      format: "esm",
      minify: true,
      sourcemap: "inline",
      // Some AWS SDK dependencies still call require(); give ESM bundles a require.
      banner: { js: "import { createRequire } from 'module'; const require = createRequire(import.meta.url);" },
      logLevel: "warning",
    }),
  ),
);
console.log(`built ${names.length} function(s): ${names.join(", ")}`);
