/**
 * Photographs 3D trees for `build_ghost_art.py`: colour with cover, and which way
 * each leaf faces.
 *
 *   node scripts/ghostart/shoot.mjs <models> <out>
 *
 * `<models>` holds Poly Haven's glTF downloads at 1K, a folder each:
 * fir_tree_01, island_tree_01, island_tree_02 and tree_small_02. `<out>` gets
 * `<name>-<side>-{colour,normal}.png`. The fir alone is half a gigabyte, so this
 * needs a real graphics card and a few minutes. An oak and a beech are not among
 * the models: those are made here, out of the same scanned branches.
 */
import { spawn } from "node:child_process";
import { createReadStream, existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { dirname, extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const [models, out] = process.argv.slice(2);
if (!models || !out) throw new Error("usage: node scripts/ghostart/shoot.mjs <models> <out>");
const HERE = dirname(fileURLToPath(import.meta.url));
const THREE = join(HERE, "../../frontend/node_modules/three");
const CHROME = process.env.CHROME ?? "C:/Program Files/Google/Chrome/Application/chrome.exe";

const fine = { model: "tree_small_02", only: "leaves|branches", scale: 1.15, centre: 3.3 };
const broad = { model: "island_tree_01", only: "leaves|branches", scale: 0.95, centre: 3.2 };
const wide = { model: "island_tree_02", only: "leaves|branches", scale: 1.05, centre: 2.4 };
const trunk = (scale) => ({ model: "tree_small_02", only: "trunk", scale });
const TWO = [0, 2.1];
const JOBS = [
  { name: "oak", seed: 11, compose: { trunk: trunk(2), crown: { at: 7.4, size: [5.2, 4.7, 5.2], count: 34, bits: [broad, wide] } }, turns: TWO, w: 1024, h: 1024 },
  { name: "beech", seed: 5, compose: { trunk: trunk(2.3), crown: { at: 8.6, size: [4.6, 6, 4.6], count: 40, bits: [fine] } }, turns: TWO, w: 1024, h: 1024 },
  { name: "poplar", seed: 9, compose: { trunk: trunk(1.8), low: 1, crown: { at: 7.6, size: [2.2, 6.6, 2.2], count: 34, bits: [{ ...fine, scale: 0.8 }] } }, turns: TWO, w: 1024, h: 1024 },
  { name: "bush", seed: 3, compose: { low: 1, crown: { at: 0.9, size: [2.6, 1.5, 1.7], count: 22, bits: [{ ...wide, scale: 0.55 }, { ...fine, scale: 0.5 }] } }, turns: TWO, w: 1024, h: 512 },
  { name: "palm", palm: 7, turns: [0], w: 700, h: 1400 },
  ...["island_tree_01", "tree_small_02"].map((name) => ({ name, url: `${name}/${name}_1k.gltf`, turns: TWO, w: 1024, h: 1024 })),
  ...["NurbsPath001", "NurbsPath004", "NurbsPath006"].map((only, i) => ({ name: `fir${i}`, url: "fir_tree_01/fir_tree_01_1k.gltf", only, turns: TWO, w: 512, h: 1024 })),
];

const PAGE = `<script type="importmap">{"imports":{"three":"/three/build/three.module.js","three/examples/jsm/":"/three/examples/jsm/"}}</script><script type="module" src="/here/stage.js"></script>`;
const ROOTS = { "/three/": THREE, "/models/": resolve(models), "/here/": HERE };
const TYPES = { ".js": "text/javascript", ".jpg": "image/jpeg", ".gltf": "model/gltf+json" };
const server = http.createServer((request, answer) => {
  const path = decodeURIComponent(request.url.split("?")[0]);
  if (path === "/") return answer.setHeader("content-type", "text/html").end(PAGE);
  const root = Object.keys(ROOTS).find((prefix) => path.startsWith(prefix));
  const file = root && normalize(join(ROOTS[root], path.slice(root.length)));
  if (!file || path.includes("..") || !existsSync(file)) return answer.writeHead(404).end();
  answer.setHeader("content-type", TYPES[extname(file)] ?? "application/octet-stream");
  answer.setHeader("content-length", statSync(file).size);
  return createReadStream(file).pipe(answer);
}).listen(0, "127.0.0.1");
await new Promise((done) => server.on("listening", done));

mkdirSync(out, { recursive: true });
const profile = mkdtempSync(join(tmpdir(), "ghost-trees-"));
const port = 10000 + Math.floor(Math.random() * 40000);
const chrome = spawn(CHROME, [
  "--headless=new", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "--no-first-run", "--enable-gpu", "--ignore-gpu-blocklist",
  "--js-flags=--max-old-space-size=8000", "about:blank",
], { stdio: "ignore" });
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
try {
  let page;
  for (let i = 0; i < 80 && !page; i += 1) {
    await sleep(200);
    page = (await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json()).catch(() => [])).find((target) => target.type === "page");
  }
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((done) => { socket.onopen = done; });
  let id = 0;
  const waiting = new Map();
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    waiting.get(message.id)?.(message);
  };
  const send = (method, params = {}) => new Promise((done) => {
    waiting.set(id += 1, done);
    socket.send(JSON.stringify({ id, method, params }));
  });
  const run = async (expression) => {
    const { error, result } = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (error || result.exceptionDetails) throw new Error(JSON.stringify(error ?? result.exceptionDetails.exception?.description).slice(0, 500));
    return result.result.value;
  };
  await send("Page.navigate", { url: `http://127.0.0.1:${server.address().port}` });
  for (let i = 0; i < 100 && !(await run("window.ready")); i += 1) await sleep(100);
  for (const job of JOBS) {
    await run(job.compose ? `compose(${job.seed},${JSON.stringify(job.compose)})` : job.palm ? `palm(${job.palm})` : `load("/models/${job.url}")`);
    for (const [side, turn] of job.turns.entries()) {
      for (const pass of ["colour", "normal"]) {
        const [, picture] = (await run(`shoot("${pass}",${turn},${job.w},${job.h},${JSON.stringify(job.only ?? "")})`)).split("|");
        writeFileSync(join(out, `${job.name}-${side}-${pass}.png`), Buffer.from(picture.split(",")[1], "base64"));
      }
    }
    console.log(job.name);
  }
  await send("Browser.close");
} finally {
  await sleep(300);
  chrome.kill();
  server.close();
  rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
