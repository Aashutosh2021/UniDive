const { Worker } = require("node:worker_threads");

const READ_TIMEOUT = 700;
const IDLE_TIMEOUT = 120000;
const MAX_PIXELS = 4_000_000;

// Accept only an unambiguous, complete label. Never turn a match into input.
function matchLabel(words, target, width, height) {
  const clean = (text) =>
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim();
  const full = clean(target).replace(/^(?:the )/, "");
  // "the copy link" may name a "Copy link" control or a "Copy" link.
  const names = [full, full.replace(/ (?:button|tab|link)$/, "")];
  if (names[1].length < 2 || /[^\x00-\x7f]/.test(target)) return null;
  const matches = [];
  let line = [];
  for (const word of words) {
    const text = clean(word.text);
    if (text) line.push({ ...word, text });
    if (!(word.flags & 2)) continue;
    if (
      line.length > 1 &&
      line[0].confidence < 0.65 &&
      /^(?:ii|ll|il|li|1)$/.test(line[0].text)
    )
      line.shift();
    if (
      names.includes(line.map((w) => w.text).join(" ")) &&
      line.every((w) => w.confidence >= 0.78)
    ) {
      const rects = line.map((w) => w.rect);
      const x = Math.round(
        (500 * (rects[0].left + rects.at(-1).right)) / width,
      );
      const y = Math.round(
        (500 *
          (Math.min(...rects.map((r) => r.top)) +
            Math.max(...rects.map((r) => r.bottom)))) /
          height,
      );
      if (x >= 0 && x <= 1000 && y >= 0 && y <= 1000) matches.push({ x, y });
    }
    line = [];
  }
  return matches.length === 1 ? matches[0] : null;
}

// Region-scoped OCR fallback when UIA has no matching control near a click.
// Matches exact lines, contiguous word spans inside a line, or strong
// multi-word prefix/token overlap within reach of the intended click point.
function matchNearbyLabel(
  words,
  target,
  point,
  bounds,
  width,
  height,
  options = {},
) {
  if (
    !Array.isArray(words) ||
    !words.length ||
    typeof target !== "string" ||
    !Number.isFinite(point?.x) ||
    !Number.isFinite(point?.y) ||
    !bounds?.width ||
    !bounds?.height ||
    !width ||
    !height
  )
    return null;
  const clean = (text) =>
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim();
  const full = clean(target).replace(/^the /, "");
  const stripped = full.replace(
    / (?:button|tab|link|chat|row|item|option|box|field|input|icon|bar|area)$/,
    "",
  );
  if (stripped.length < 2 || /[^\x00-\x7f]/.test(target)) return null;
  const targetTokens = stripped.split(" ").filter((w) => w.length >= 2);
  const sx = bounds.width / 1000;
  const sy = bounds.height / 1000;
  const px = point.x * sx;
  const py = point.y * sy;
  const reach = Math.min(320, 0.15 * Math.max(bounds.width, bounds.height));
  const candidates = [];
  const globalCandidates = [];
  const pushSpan = (span, score) => {
    if (!span.length) return;
    const avgConf =
      span.reduce((sum, w) => sum + (w.confidence ?? 1), 0) / span.length;
    if (avgConf < 0.65) return;
    const rects = span.map((w) => w.rect);
    const x = Math.round((500 * (rects[0].left + rects.at(-1).right)) / width);
    const y = Math.round(
      (500 *
        (Math.min(...rects.map((r) => r.top)) +
          Math.max(...rects.map((r) => r.bottom)))) /
        height,
    );
    if (x < 0 || x > 1000 || y < 0 || y > 1000) return;
    const dist = Math.hypot(x * sx - px, y * sy - py);
    if (dist <= reach) candidates.push({ x, y, score, dist });
    else if (options.allowGlobal && score >= 2 && avgConf >= 0.72)
      globalCandidates.push({ x, y, score, dist });
  };
  let line = [];
  for (const word of words) {
    const text = clean(word.text || "");
    if (text) line.push({ ...word, text });
    if (!(word.flags & 2)) continue;
    if (line.length) {
      const lineText = line.map((w) => w.text).join(" ");
      if (lineText === full || lineText === stripped) {
        pushSpan(line, 3);
      } else {
        const needle = stripped.split(" ");
        let matched = false;
        if (needle.length >= 1 && needle.length <= line.length) {
          for (let i = 0; i <= line.length - needle.length; i++) {
            let ok = true;
            for (let j = 0; j < needle.length; j++) {
              if (line[i + j].text !== needle[j]) {
                ok = false;
                break;
              }
            }
            if (ok) {
              pushSpan(line.slice(i, i + needle.length), 2);
              matched = true;
            }
          }
        }
        if (!matched && targetTokens.length >= 2) {
          const lineWords = line.filter((w) => w.text.length >= 2);
          const lineSet = new Set(lineWords.map((w) => w.text));
          const uniqueTarget = [...new Set(targetTokens)];
          const common = uniqueTarget.filter((w) => lineSet.has(w)).length;
          const denom = Math.min(lineSet.size, uniqueTarget.length);
          if (denom >= 2 && common >= 2 && common / denom >= 0.5) {
            const matchedSpan = line.filter((w) =>
              targetTokens.includes(w.text),
            );
            pushSpan(matchedSpan.length ? matchedSpan : line, 1);
          }
        }
      }
    }
    line = [];
  }
  if (!candidates.length) {
    if (!options.allowGlobal || !globalCandidates.length) return null;
    globalCandidates.sort((a, b) => b.score - a.score || a.dist - b.dist);
    const best = globalCandidates[0];
    const sameTier = globalCandidates.filter((c) => c.score === best.score);
    if (sameTier.length > 1 && sameTier[1].dist < 2 * sameTier[0].dist)
      return null;
    return { x: best.x, y: best.y };
  }
  candidates.sort((a, b) => b.score - a.score || a.dist - b.dist);
  const best = candidates[0];
  const sameTier = candidates.filter((c) => c.score === best.score);
  if (sameTier.length > 1 && sameTier[1].dist - sameTier[0].dist < 4)
    return null;
  return { x: best.x, y: best.y };
}

function decodeFrame(frame) {
  const { nativeImage } = require("electron");
  const img = nativeImage.createFromDataURL(frame);
  const { width, height } = img.getSize();
  if (!width || !height || width * height > MAX_PIXELS) return null;
  return { width, height, data: img.toBitmap() };
}

// Keep one OCR worker and its engine alive across requests. Requests carry an
// id so a timed-out or aborted response can never resolve a later request.
// Only one read runs in the worker at a time: concurrent reads wait in this
// pool's queue instead of piling bitmaps onto the worker's own queue. A queued
// read that is cancelled or times out is dropped before it ever reaches the
// worker, and losing the active read terminates the worker so the next live
// read starts a fresh one instead of waiting behind a job nobody will collect.
class LabelPool {
  constructor(options = {}) {
    this.timeout = options.timeout ?? READ_TIMEOUT;
    this.raw = options.raw === true;
    this.idleMs = options.idleMs ?? IDLE_TIMEOUT;
    this.decode = options.decode ?? decodeFrame;
    this.createWorker =
      options.createWorker ??
      (() =>
        new Worker(require.resolve("./label-worker"), {
          stdout: true,
          stderr: true,
          env: {},
        }));
    this.worker = null;
    this.active = null;
    this.queue = [];
    this.pending = new Map();
    this.nextId = 0;
    this.idleTimer = null;
  }

  ensureWorker() {
    clearTimeout(this.idleTimer);
    this.idleTimer = null;
    if (this.worker) return this.worker;
    const worker = (this.worker = this.createWorker());
    worker.on("message", (message) => this.receive(worker, message));
    worker.on("error", () => this.fail(worker));
    worker.on("exit", () => this.fail(worker));
    worker.unref?.();
    return worker;
  }

  receive(worker, message) {
    if (worker !== this.worker) return;
    const request = this.pending.get(message?.id);
    if (!request || request !== this.active) return;
    this.finish(request.id, {
      words: message.words,
      width: request.width,
      height: request.height,
    });
  }

  finish(id, value) {
    const request = this.pending.get(id);
    if (!request) return;
    this.pending.delete(id);
    clearTimeout(request.timer);
    request.signal?.removeEventListener("abort", request.abort);
    if (this.active === request) this.active = null;
    request.resolve(value);
    this.afterSettle();
  }

  // Abort or timeout. A queued request is simply dropped from the queue; an
  // active one takes its busy worker with it so nothing stays queued behind a
  // job nobody will ever collect.
  cancel(id) {
    const request = this.pending.get(id);
    if (!request) return;
    if (request === this.active) this.dropWorker(true);
    else {
      const index = this.queue.indexOf(request);
      if (index !== -1) this.queue.splice(index, 1);
    }
    this.finish(id, null);
  }

  // Terminate the current worker and drop every reference to it, leaving no
  // live worker behind. The next live read builds a fresh one.
  dropWorker(terminate) {
    clearTimeout(this.idleTimer);
    this.idleTimer = null;
    const worker = this.worker;
    this.worker = null;
    this.active = null;
    if (worker && terminate) worker.terminate();
  }

  // Hand at most one queued request to the worker.
  pump() {
    while (!this.active && this.queue.length) {
      const request = this.queue.shift();
      if (this.pending.get(request.id) !== request) continue;
      let worker;
      try {
        worker = this.ensureWorker();
      } catch {
        this.finish(request.id, null);
        continue;
      }
      this.active = request;
      worker.ref?.();
      try {
        worker.postMessage({
          id: request.id,
          ...(this.raw ? { raw: true } : {}),
          width: request.width,
          height: request.height,
          data: request.data,
        });
      } catch {
        this.dropWorker(true);
        this.finish(request.id, null);
      }
    }
  }

  afterSettle() {
    this.pump();
    if (this.pending.size) return;
    this.worker?.unref?.();
    if (!this.worker) return;
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      if (!this.worker || this.pending.size) return;
      const worker = this.worker;
      this.worker = null;
      this.active = null;
      this.idleTimer = null;
      worker.terminate();
    }, this.idleMs);
    this.idleTimer.unref?.();
  }

  fail(worker) {
    if (worker !== this.worker) return;
    this.dropWorker(true);
    this.queue = [];
    for (const id of [...this.pending.keys()]) this.finish(id, null);
  }

  read(frame, signal) {
    if (!frame || signal?.aborted) return Promise.resolve(null);
    let image;
    try {
      image = this.decode(frame);
    } catch {
      return Promise.resolve(null);
    }
    if (!image) return Promise.resolve(null);
    const { width, height, data } = image;
    if (!width || !height || width * height > MAX_PIXELS)
      return Promise.resolve(null);
    return new Promise((resolve) => {
      const id = ++this.nextId;
      const request = { id, resolve, width, height, data, signal };
      request.abort = () => this.cancel(id);
      request.timer = setTimeout(() => this.cancel(id), this.timeout);
      this.pending.set(id, request);
      this.queue.push(request);
      signal?.addEventListener("abort", request.abort, { once: true });
      this.pump();
    });
  }

  close() {
    clearTimeout(this.idleTimer);
    this.idleTimer = null;
    this.queue = [];
    const worker = this.worker;
    this.worker = null;
    this.active = null;
    for (const id of [...this.pending.keys()]) this.finish(id, null);
    worker?.terminate();
  }
}

let pool;
let cropPool;

// Resolve the OCR words of one frame, or null.
function readWords(frame, signal) {
  if (!frame || signal?.aborted) return Promise.resolve(null);
  if (!pool) pool = new LabelPool();
  return pool.read(frame, signal);
}

// Fast 2x-upscaled raw OCR around a candidate point (0..1000 norm coords).
// Bypasses the high-contrast white-text mask so dark/colored UI text works.
async function readCropWords(frame, point, signal) {
  if (
    typeof frame !== "string" ||
    !frame.startsWith("data:image/") ||
    !Number.isFinite(point?.x) ||
    !Number.isFinite(point?.y) ||
    signal?.aborted
  )
    return null;
  const { nativeImage } = require("electron");
  const img = nativeImage.createFromDataURL(frame);
  const { width, height } = img.getSize();
  if (!width || !height) return null;
  const cw = Math.min(720, width);
  const ch = Math.min(260, height);
  const cx = Math.round((point.x * width) / 1000);
  const cy = Math.round((point.y * height) / 1000);
  const ox = Math.max(0, Math.min(width - cw, cx - Math.round(cw / 2)));
  const oy = Math.max(0, Math.min(height - ch, cy - Math.round(ch / 2)));
  const resized = img
    .crop({ x: ox, y: oy, width: cw, height: ch })
    .resize({ width: cw * 2, height: ch * 2, quality: "best" });
  cropPool ??= new LabelPool({
    timeout: 3500,
    idleMs: 60000,
    raw: true,
    decode: (job) => job,
  });
  const res = await cropPool.read(
    { width: cw * 2, height: ch * 2, data: resized.toBitmap() },
    signal,
  );
  if (!res) return null;
  const words = (res.words || []).map((w) => ({
    ...w,
    rect: {
      left: ox + w.rect.left / 2,
      top: oy + w.rect.top / 2,
      right: ox + w.rect.right / 2,
      bottom: oy + w.rect.bottom / 2,
    },
  }));
  return { width, height, words };
}

function closeLabelWorker() {
  pool?.close();
  pool = null;
  cropPool?.close();
  cropPool = null;
}

// Find one target on a frame. The demo recorder uses this directly.
function readLabel(frame, target, signal, read = readWords) {
  return read(frame, signal).then(
    (r) => r && matchLabel(r.words, target, r.width, r.height),
  );
}

module.exports = {
  matchLabel,
  matchNearbyLabel,
  readWords,
  readCropWords,
  readLabel,
  LabelPool,
  closeLabelWorker,
};
