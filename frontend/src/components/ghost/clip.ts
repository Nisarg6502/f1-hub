/**
 * Saves what is on the screen as a video, without anything being uploaded.
 *
 * Each frame is copied, as wide as a cinema screen, to a second canvas with a
 * line of credits on it. The browser's own recorder turns that and the engine
 * sound into a file.
 */

import type { GhostRuntime } from "./runtime";

/** The shape of the picture. */
export const SCOPE = 2.39;
/** The most of the screen each black bar takes, in hundredths, so a phone held upright gets a tall picture. */
export const BARS = 14;
export const CLIP_SECONDS = 15;

/** What to record as, best first. Only the newest browsers write MP4. */
const FORMATS = [
  "video/mp4;codecs=avc1.64002A,mp4a.40.2",
  "video/mp4;codecs=avc1.640028,mp4a.40.2",
  "video/mp4",
  "video/webm;codecs=vp9,opus",
  "video/webm;codecs=vp8,opus",
  "video/webm",
];

const format = () =>
  typeof MediaRecorder === "undefined" || !("captureStream" in HTMLCanvasElement.prototype)
    ? null
    : FORMATS.find((type) => MediaRecorder.isTypeSupported(type)) ?? null;

export const canClip = () => format() !== null;

export interface Clip {
  /** Finish early and throw it away. */
  drop: () => void;
}

export function recordClip(runtime: GhostRuntime, options: {
  sound: MediaStreamTrack | null;
  /** The lines in the corner, asked for every frame. */
  credit: () => readonly string[];
  name: string;
  /** 0 to 1, a few times a second. */
  onProgress: (done: number) => void;
  onEnd: (saved: boolean) => void;
}): Clip | null {
  const type = format();
  const paper = document.createElement("canvas");
  const pen = paper.getContext("2d", { alpha: false });
  if (!type || !pen) return null;

  let recorder: MediaRecorder | null = null;
  // Counted while there is something moving to film: not while the lap is
  // paused, nor behind another tab.
  let spent = 0, last = 0, over = false;
  const face = getComputedStyle(document.body).fontFamily;
  const rest = () => { if (recorder?.state === "recording") recorder.pause(); };
  const away = () => { if (document.hidden) rest(); };
  document.addEventListener("visibilitychange", away);
  const parts: Blob[] = [];
  const stop = (keep: boolean) => {
    if (over) return;
    over = true;
    letGo();
    document.removeEventListener("visibilitychange", away);
    if (recorder && recorder.state !== "inactive") {
      recorder.onstop = () => {
        recorder!.stream.getVideoTracks().forEach((track) => track.stop());
        if (keep && parts.length) save(new Blob(parts, { type: type.split(";")[0] }), `${options.name}.${type.includes("mp4") ? "mp4" : "webm"}`);
        options.onEnd(keep && parts.length > 0);
      };
      recorder.stop();
    } else options.onEnd(false);
  };

  const letGo = runtime.onDrawn((screen) => {
    if (!runtime.state.playing) {
      rest();
      return;
    }
    const now = performance.now(), since = now - last;
    // About sixty a second at most, however fast the screen is. A 144 Hz one is
    // drawn on every 14 ms, and leaving out every second of those would show.
    if (since < 11.5) return;
    last = now;
    // What the black bars leave, less the sides of a very wide screen.
    const wide = Math.min(screen.width, screen.height * SCOPE);
    const tall = Math.min(screen.height, Math.max(wide / SCOPE, screen.height * (1 - BARS / 50)));
    if (!recorder) {
      paper.width = Math.round(Math.min(1920, wide) / 2) * 2;
      paper.height = Math.round((paper.width * tall) / wide / 2) * 2;
    }
    pen.drawImage(screen, (screen.width - wide) / 2, (screen.height - tall) / 2, wide, tall, 0, 0, paper.width, paper.height);
    let up = 0;
    [...options.credit()].reverse().forEach((line, i, lines) => {
      // The lap is the last to be read here, and the biggest.
      let size = Math.round(paper.height * (i === lines.length - 1 ? 0.027 : 0.019));
      pen.font = `600 ${size}px ${face}`;
      // It has to fit across a tall picture too.
      const excess = pen.measureText(line).width / (paper.width - size * 2.8);
      if (excess > 1) {
        size /= excess;
        pen.font = `600 ${size}px ${face}`;
      }
      up ||= size * 1.3;
      pen.fillStyle = "rgba(255,246,236,.78)";
      pen.fillText(line, paper.height * 0.038, paper.height - up);
      up += size * 1.35;
    });

    if (!recorder) {
      const stream = paper.captureStream();
      if (options.sound) stream.addTrack(options.sound);
      try {
        recorder = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 9_000_000 });
        recorder.ondataavailable = (event) => { if (event.data.size) parts.push(event.data); };
        recorder.onerror = () => stop(false);
        recorder.start(1000);
      } catch {
        recorder = null;
        stop(false);
        return;
      }
    } else if (recorder.state === "paused") recorder.resume();
    else spent += since;
    const done = spent / 1000 / CLIP_SECONDS;
    options.onProgress(Math.min(1, done));
    if (done >= 1) stop(true);
  });
  return { drop: () => stop(false) };
}

function save(blob: Blob, name: string) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}
