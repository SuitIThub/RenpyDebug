import * as esbuild from "esbuild";

const production = process.argv.includes("--production");
const watch = process.argv.includes("--watch");

const extensionConfig = {
  entryPoints: ["src/extension.ts"],
  bundle: true,
  outfile: "out/extension.js",
  external: ["vscode"],
  format: "cjs",
  platform: "node",
  target: "node18",
  sourcemap: !production,
  minify: production,
  logLevel: "info",
};

const adapterConfig = {
  entryPoints: ["src/debug/debugAdapter.ts"],
  bundle: true,
  outfile: "out/debugAdapter.js",
  external: ["vscode"],
  format: "cjs",
  platform: "node",
  target: "node18",
  sourcemap: !production,
  minify: production,
  logLevel: "info",
};

async function build() {
  if (watch) {
    const extCtx = await esbuild.context(extensionConfig);
    const adapterCtx = await esbuild.context(adapterConfig);
    await extCtx.watch();
    await adapterCtx.watch();
    console.log("Watching...");
  } else {
    await esbuild.build(extensionConfig);
    await esbuild.build(adapterConfig);
  }
}

build().catch((e) => {
  console.error(e);
  process.exit(1);
});
