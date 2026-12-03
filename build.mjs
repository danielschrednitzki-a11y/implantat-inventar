// Baut die App nach dist/ – dieser Ordner wird 1:1 auf einen statischen Webspeicher kopiert.
//   npm run build          -> dist/
//   npm run dev            -> dist/ + lokaler Testserver http://localhost:8080
import * as esbuild from "esbuild";
import { cpSync, mkdirSync, rmSync } from "node:fs";
import http from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";

const out = "dist";
// Versionskennung: Dateien werden mit ?v=… eingebunden, damit Browser nach einer Änderung nicht die alte Fassung aus dem Zwischenspeicher nehmen
const BUILD = Date.now().toString(36);
rmSync(out, { recursive: true, force: true });
mkdirSync(out);
cpSync("public", out, { recursive: true });
cpSync("node_modules/zxing-wasm/dist/reader/zxing_reader.wasm", `${out}/zxing_reader.wasm`);
cpSync("vorlage/Implantat-Inventar.xlsx", `${out}/Implantat-Inventar-Vorlage.xlsx`);

await esbuild.build({
  entryPoints: ["src/main.js"],
  loader: { ".sql": "text" },
  define: { __BUILD__: JSON.stringify(BUILD) },
  bundle: true,
  format: "esm",
  target: ["safari15", "chrome100"],
  minify: true,
  sourcemap: true,
  outfile: `${out}/app.js`,
  logLevel: "info",
});

// Versionsdatei (die App prüft regelmäßig, ob es eine neuere Fassung gibt) und Cache-Busting in index.html
{
  const fs = await import("node:fs");
  fs.writeFileSync(`${out}/version.json`, JSON.stringify({ build: BUILD }));
  const html = fs.readFileSync(`${out}/index.html`, "utf8")
    .replace('href="style.css"', `href="style.css?v=${BUILD}"`).replace('src="app.js"', `src="app.js?v=${BUILD}"`);
  fs.writeFileSync(`${out}/index.html`, html);
}

// Variante für die Online-Vorschau (claude.ai-Artefakt): nur Seiteninhalt, ohne html/head-Gerüst
{
  const html = await readFile(`${out}/index.html`, "utf8");
  const titel = html.match(/<title>.*?<\/title>/s)[0];
  const body = html.match(/<body>(.*)<\/body>/s)[1];
  (await import("node:fs")).writeFileSync(`${out}/vorschau.html`,
    `${titel}\n<meta name="claude:viewport-fit-sides" content="cover">\n<link rel="stylesheet" href="style.css">\n${body.trim()}\n`);
}

if (process.argv.includes("--serve")) {
  const typ = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".wasm": "application/wasm", ".map": "application/json", ".xlsx": "application/octet-stream" };
  http.createServer(async (req, res) => {
    const p = path.join(out, decodeURIComponent(req.url.split("?")[0]).replace(/\/$/, "/index.html"));
    try { res.writeHead(200, { "Content-Type": typ[path.extname(p)] || "application/octet-stream" }); res.end(await readFile(p)); }
    catch { res.writeHead(404); res.end("nicht gefunden"); }
  }).listen(8080, () => console.log("Test: http://localhost:8080"));
}
