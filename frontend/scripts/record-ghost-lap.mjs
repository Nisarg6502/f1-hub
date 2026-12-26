#!/usr/bin/env node
/**
 * Records the clip on the home page's "Ghost laps" widget from the real thing.
 *
 *   cd frontend && npm run dev            # in another terminal
 *   node scripts/record-ghost-lap.mjs --url http://localhost:3000
 *
 * Writes public/showcase/ghost-lap.mp4 and .jpg. It works the way
 * `record-showcase.mjs` does (headless Chrome with a real GPU, `MediaRecorder`
 * on the WebGL canvas, ffmpeg), so read that file for the reasons. It needs a
 * dev server because `window.__ghost` only exists there.
 *
 * --shots is a list of round/camera:start:seconds, start being lap time in
 * seconds. The weather is always the lap's own, so rain means it rained.
 */

import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const args = {};
for (let i = 2; i < process.argv.length; i += 2) args[process.argv[i].replace(/^--/, "")] = process.argv[i + 1];

const BASE = (args.url ?? "http://localhost:3000").replace(/\/$/, "");
const PORT = Number(args.port ?? 9335);
const FFMPEG = args.ffmpeg ?? "ffmpeg";
const OUT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "public", "showcase");
const SHOTS = (args.shots ?? "6/onboard:12.8:3.6,20/chase:8.6:3.2,21/chase:44:3.2,15/chase:12.6:2.8,10/onboard:33.4:3.2").split(",").map((shot) => {
  const [round, camera, at, seconds] = shot.split(/[/:]/);
  return { round, camera, at: Number(at), seconds: Number(seconds) };
});
/** Shots of one circuit in a row are filmed in one go. */
const SCENES = SHOTS.reduce((scenes, shot) => {
  if (scenes.at(-1)?.[0].round === shot.round) scenes.at(-1).push(shot);
  else scenes.push([shot]);
  return scenes;
}, []);
/** A shot this much shorter than it was asked to be is shot again. */
const SHORT = 0.93;
const FFPROBE = args.ffprobe ?? "ffprobe";

const chromePath = [
  args.chrome,
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
].find((path) => path && existsSync(path));
if (!chromePath) throw new Error("Chrome not found; pass --chrome <path>");

/** Seconds of film there really are in a recording. */
function lengthOf(file) {
  const { stdout } = spawnSync(FFPROBE, ["-v", "error", "-show_entries", "packet=pts_time", "-of", "csv=p=0", file], { encoding: "utf8" });
  return Math.max(0, ...stdout.split(/\s+/).map((line) => Number.parseFloat(line)).filter(Number.isFinite));
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const profile = mkdtempSync(join(tmpdir(), "apex-ghost-clip-"));
const chrome = spawn(
  chromePath,
  [
    "--headless=new", `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`,
    "--window-size=1280,720", "--hide-scrollbars", "--enable-gpu",
    ...(process.platform === "win32" ? ["--use-angle=d3d11"] : ["--use-gl=angle", "--ignore-gpu-blocklist"]),
    "about:blank",
  ],
  { stdio: "ignore" },
);

let socket;
let nextId = 1;
const pending = new Map();
const send = (method, params = {}) =>
  new Promise((done, fail) => {
    pending.set(nextId, { done, fail });
    socket.send(JSON.stringify({ id: nextId, method, params }));
    nextId += 1;
  });
async function evaluate(expression) {
  const { result, exceptionDetails } = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
  return result.value;
}

try {
  for (let attempt = 0; !socket; attempt += 1) {
    if (attempt > 60) throw new Error("could not reach Chrome");
    await sleep(500);
    const pages = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json()).catch(() => []);
    const page = pages.find((target) => target.type === "page");
    if (!page) continue;
    socket = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((done, fail) => { socket.onopen = done; socket.onerror = fail; });
    socket.onmessage = ({ data }) => {
      const message = JSON.parse(data);
      const waiter = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) waiter?.fail(new Error(message.error.message));
      else waiter?.done(message.result);
    };
  }
  await send("Page.enable");
  await send("Page.setBypassCSP", { enabled: true });
  await send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 720, deviceScaleFactor: 1.25, mobile: false });
  const reels = [];
  /** Seconds of each that go in. */
  const lengths = [];
  for (const shots of SCENES) {
    await send("Page.navigate", { url: `${BASE}/ghost/${args.season ?? 2026}/${shots[0].round}` });
    for (let waited = 0; !(await evaluate("Boolean(window.__ghost && [...document.querySelectorAll('button')].some((b) => b.textContent.includes('Watch the lap')))")); waited += 1) {
      if (waited > 240) throw new Error("the 3D scene never loaded");
      await sleep(500);
    }
    await sleep(1500);
    await evaluate("[...document.querySelectorAll('button')].find((b) => b.textContent.includes('Watch the lap')).click()");
    await evaluate("__ghost.set({ visible: __ghost.actors.slice(0, 6).map((a) => a.id) })");

    const wanted = shots.reduce((sum, shot) => sum + shot.seconds, 0);
    const raw = join(profile, `capture-${reels.length}.webm`);
    // A browser that cannot encode as fast as it draws drops the end of the shot,
    // and says nothing.
    for (let take = 1; ; take += 1) {
      const encoded = await evaluate(`(async () => {
        const wait = (ms) => new Promise((done) => setTimeout(done, ms));
        const shots = ${JSON.stringify(shots)};
        const cue = (shot) => { __ghost.set({ camera: shot.camera }); __ghost.seek(shot.at); };
        // Each camera once first, so that nothing is being built while it is filmed.
        for (const shot of shots) { cue(shot); await wait(1500); }
        const recorder = new MediaRecorder(document.querySelector("canvas").captureStream(30), { mimeType: "video/webm;codecs=vp8", videoBitsPerSecond: 24_000_000 });
        const chunks = [];
        recorder.ondataavailable = (event) => event.data.size && chunks.push(event.data);
        const stopped = new Promise((done) => { recorder.onstop = done; });
        cue(shots[0]);
        recorder.start(250);
        for (const [i, shot] of shots.entries()) {
          if (i) cue(shot);
          await wait(shot.seconds * 1000);
        }
        recorder.stop();
        await stopped;
        return new Promise((done) => {
          const reader = new FileReader();
          reader.onload = () => done(String(reader.result).split(",")[1]);
          reader.readAsDataURL(new Blob(chunks));
        });
      })()`);

      writeFileSync(raw, Buffer.from(encoded, "base64"));
      const seconds = lengthOf(raw);
      console.log(`${shots.map((shot) => `${shot.round}/${shot.camera}`).join(" ")}: ${seconds.toFixed(1)} of ${wanted.toFixed(1)} s`);
      if (seconds >= wanted * SHORT) break;
      if (take === 4) throw new Error("this machine is too busy to film: four takes all came out short");
    }
    reels.push(raw);
    lengths.push(Math.min(wanted, lengthOf(raw)));
  }
  const ffmpeg = (...list) => {
    if (spawnSync(FFMPEG, ["-y", "-loglevel", "error", ...list], { stdio: "inherit" }).status !== 0) throw new Error("ffmpeg failed");
  };
  const total = lengths.reduce((sum, seconds) => sum + seconds, 0);
  const cut = lengths.map((seconds, i) => {
    return `[${i}:v]scale=1280:720:flags=lanczos,fps=30,setsar=1,trim=duration=${seconds},setpts=PTS-STARTPTS[s${i}]`;
  });
  const joined = `${cut.join(";")};${SCENES.map((_, i) => `[s${i}]`).join("")}concat=n=${SCENES.length}:v=1:a=0`;
  const clip = join(OUT, "ghost-lap.mp4");
  ffmpeg(...reels.flatMap((reel) => ["-i", reel]), "-filter_complex",
    `${joined},fade=t=in:st=0:d=0.3,fade=t=out:st=${total - 0.4}:d=0.4[out]`, "-map", "[out]", "-an",
    "-c:v", "libx264", "-preset", "slow", "-crf", args.crf ?? "28", "-pix_fmt", "yuv420p", "-movflags", "+faststart", clip);
  ffmpeg("-ss", args.still ?? "3.6", "-i", clip, "-frames:v", "1", "-q:v", "4", join(OUT, "ghost-lap.jpg"));
  console.log(`wrote ${join(OUT, "ghost-lap.mp4")} and .jpg`);
} finally {
  socket?.close();
  chrome.kill();
  await sleep(500);
  rmSync(profile, { recursive: true, force: true });
}
