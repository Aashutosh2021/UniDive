const $ = (id) => document.getElementById(id);
const input = $("prompt");
const panel = $("bar");
const wave = new Wave($("wave"));
$("gear").append(draw("gear"));
$("go").append(draw("mic"));
$("stop").append(draw("stop"));
$("hideBar").append(draw("close"));
$("hideBar").onclick = () => sky.send("hide");
const barHint = $("barHint");
let hintTimer;

let prefs,
  // What the bar is doing. Only the main process changes it, except for a
  // voice session that is starting here.
  mode = "idle",
  said = "",
  hint = "",
  over = false,
  voice = false,
  // One tap on Space mutes UniDive while it listens.
  muted = false,
  audioReady = false,
  busy = false,
  stream,
  context,
  audioTimer,
  doneTimer,
  recordTimer,
  recorder,
  displayStreams = [],
  desktopRect = null,
  opening,
  openingScreens = null,
  displayVersion = 0,
  version = 0;
function screenKey(screens) {
  if (!screens) return "";
  return JSON.stringify({
    bounds: screens.bounds || null,
    displays: (screens.displays || []).map((d) => ({
      id: d.id,
      bounds: d.bounds,
    })),
  });
}

// The window is transparent, so it must never be larger than what is drawn.
// Grow it before the bar grows and shrink it after, or the edges are cut off.
let size = { width: 240, height: 42 },
  shrink;
const measure = document.createElement("canvas").getContext("2d");
function wantedWidth() {
  if (!$("sheet").hidden || !$("settings").hidden) return 352;
  if (mode === "idle" && (!hint || input.value))
    return over || input.value ? 320 : 240;
  if (mode === "listening" && !said && !muted) return 190;
  const style = getComputedStyle(input);
  measure.font = style.font || style.fontSize + " sans-serif";
  const extra = { listening: 180, paused: 88 + $("carry").offsetWidth };
  return Math.min(
    400,
    Math.max(
      220,
      Math.ceil(measure.measureText(said || hint).width) + (extra[mode] || 118),
    ),
  );
}
function resize(width, height) {
  if (width === size.width && height === size.height) return;
  size = { width, height };
  sky.send("resize", width, height);
}
function shortcutHint(keys) {
  clearTimeout(hintTimer);
  if (!keys?.length) {
    if (barHint.hidden) return;
    barHint.hidden = true;
    // Immediately release the transparent strip under the bar to clicks.
    resize(size.width, panel.offsetHeight);
  } else {
    if (mode !== "idle" || !$("settings").hidden || !$("sheet").hidden) return;
    barHint.querySelector("kbd").textContent = keys.join(" + ");
    barHint.hidden = false;
    hintTimer = setTimeout(() => shortcutHint(null), 2000);
  }
  fit();
}
function fit() {
  const width = wantedWidth();
  panel.style.width = width + "px";
  const height = panel.offsetHeight + barHint.offsetHeight;
  if (!height) return;
  resize(Math.max(width, size.width), Math.max(height, size.height));
  clearTimeout(shrink);
  shrink = setTimeout(
    () => resize(width, panel.offsetHeight + barHint.offsetHeight),
    430,
  );
}
new ResizeObserver(fit).observe(panel);
// Long pages scroll inside the sheet, so the bar stays in reach.
function setRoom() {
  const room = Math.max(160, (screen.availHeight || 800) - 24);
  $("settings").style.maxHeight = room + "px";
  $("sheet").style.maxHeight = room - 42 + "px";
}
setRoom();

function announce(text) {
  if ($("live").textContent !== text) $("live").textContent = text;
}
function refresh() {
  const typed = !!input.value.trim();
  const idle = mode === "idle";
  const running = voice || busy || ["listening", "working"].includes(mode);
  const recording = mode === "recording";
  // Muted while listening: it says so in place of the voice.
  const quiet = muted && mode === "listening";
  panel.classList.toggle("wide", idle && (over || typed));
  panel.classList.toggle("listening", mode === "listening");
  panel.classList.toggle("heard", mode === "listening" && !!said);
  panel.classList.toggle("muted", quiet);
  input.hidden = !idle;
  input.placeholder =
    !$("sheet").hidden && $("sheet").dataset.kind === "reply"
      ? tr("Ask a follow-up…")
      : hint || tr("Ask Opensky…");
  $("words").hidden = idle || (mode === "listening" && !said && !quiet);
  $("words").textContent = quiet ? tr("Muted · Tap Space to unmute") : said;
  $("rec").hidden = !recording;
  $("wave").hidden = mode !== "listening" || quiet;
  $("gear").hidden = !idle || !!prefs?.wayland;
  $("hideBar").hidden = !idle || running || !!prefs?.wayland;
  $("carry").hidden = mode !== "paused";
  $("mark").hidden = !["working", "done"].includes(mode);
  $("mark").className = "st " + (mode === "done" ? "ok" : "go");
  $("stop").hidden = !(running || recording);
  // Typing works without a microphone. The button then sends what's written.
  const voiceOff = prefs?.wayland || prefs?.voice === false;
  $("go").hidden =
    running || recording || ["paused", "done"].includes(mode)
      ? true
      : voiceOff && !typed;
  $("go").classList.toggle("mic", !typed);
  $("go").classList.toggle("stop", typed);
  $("go").replaceChildren(draw(typed ? "send" : "mic"));
  $("go").title = tr(typed ? "Send" : "Start listening");
  $("go").setAttribute("aria-label", $("go").title);
  if (mode === "listening" && !quiet) wave.start();
  else wave.stop();
  if (!idle || running || typed || !$("settings").hidden || !$("sheet").hidden)
    shortcutHint(null);
  fit();
}
function show(next, text = "") {
  clearTimeout(doneTimer);
  clearInterval(recordTimer);
  mode = next;
  said = text;
  hint = "";
  if (!["idle", "listening"].includes(next)) closeSheet();
  announce(next === "listening" ? tr("Listening") : text);
  refresh();
}
function closeSheet() {
  $("sheet").hidden = true;
  $("sheet").dataset.kind = "";
  $("sheet").replaceChildren();
}
function openSheet(kind, ...nodes) {
  if (!$("settings").hidden) closeSettings();
  $("sheet").replaceChildren(...nodes.filter(Boolean));
  $("sheet").dataset.kind = kind;
  $("sheet").hidden = false;
  $("sheet").scrollTop = 0;
  refresh();
}

// Replies are data. Only bold, lists and web addresses get any formatting.
function inline(text) {
  return text
    .split(/(\*\*[^*\n]+\*\*|https:\/\/[^\s<>"”)\]]+[^\s<>"”)\].,;:!?])/)
    .filter(Boolean)
    .map((part) =>
      part.startsWith("**") && part.endsWith("**") && part.length > 4
        ? h("b", null, part.slice(2, -2))
        : part.startsWith("https://")
          ? h(
              "a",
              {
                role: "link",
                tabindex: "0",
                onclick: () => sky.invoke("openLink", part).catch(fail),
                onkeydown: (e) => e.key === "Enter" && e.currentTarget.click(),
              },
              part,
            )
          : part,
    );
}
function reply(text) {
  const node = h(".reply", { tabindex: "0", dir: "auto", lang: input.lang });
  let list;
  for (const line of text.split("\n")) {
    const item = /^\s*(?:([-*•])|\d+[.)])\s+(.+)/.exec(line);
    if (item) {
      const kind = item[1] ? "ul" : "ol";
      if (list?.localName !== kind) node.append((list = h(kind)));
      list.append(h("li", null, ...inline(item[2])));
      continue;
    }
    list = null;
    const plain = line.trim().replace(/^#{1,6}\s+/, "");
    if (plain) node.append(h("p", null, ...inline(plain)));
  }
  return node;
}
// Keep the scroll container and unchanged paragraphs while the answer grows.
// Replacing the sheet on each update drops keyboard focus and text selection.
function showReply(text) {
  const next = reply(text);
  const current = document.querySelector("#sheet .reply");
  if (!current) return openSheet("reply", next);
  const top = current.scrollTop;
  const focused = current.contains(document.activeElement);
  current.lang = next.lang;
  let index = 0;
  for (const child of [...next.children]) {
    const old = current.children[index++];
    if (!old) current.append(child);
    else if (!old.isEqualNode(child)) old.replaceWith(child);
  }
  while (current.children.length > index) current.lastChild.remove();
  if (focused && !current.contains(document.activeElement))
    current.focus({ preventScroll: true });
  current.scrollTop = top;
  refresh();
}
// A problem or a decision. The main process sends the words and names the
// action behind each button. Nothing here can approve anything.
function notice({ title, text, left, right, progress }) {
  mode = "idle";
  said = "";
  const button = (kind, b) =>
    btn(kind, b.label, () => {
      closeSheet();
      refresh();
      if (b.act === "settings") openSettings(b.page);
      else if (b.act === "mic") sky.invoke("permissions", "mic").catch(fail);
      else sky.send("next", b.act);
    });
  const buttons = [left && button("sec", left), right && button("pri", right)];
  openSheet(
    "notice",
    h("b.sh", null, title),
    h("p.sp2", { dir: "auto" }, text),
    progress !== undefined &&
      h(".prog", null, h("i", { style: `width:${progress}%` })),
    (left || right) && two(...buttons.filter(Boolean)),
  );
  announce(title + ". " + text);
}
// Something to say when the bar has nothing else to show. It never covers a
// reply, a problem or Settings, and never interrupts listening.
let offered,
  settled = false;
function offer(data = offered) {
  offered = data;
  if (!data || !settled) return;
  if (voice || busy || starting !== undefined || mode !== "idle") return;
  if (!$("settings").hidden || !$("sheet").hidden || input.value.trim()) return;
  offered = undefined;
  notice(data);
  $("sheet").dataset.kind = "offer";
}
function fail(e) {
  notice({
    title: tr("That didn’t work"),
    text: tr(reason(e)),
    right: { label: tr("OK"), act: "dismiss" },
  });
}
function finish({ kind, text, notice: problem }) {
  clearTimeout(startErrorTimer);
  if (kind === "notice") return notice(problem);
  if (kind === "paused") return show("paused", text);
  if (kind === "missed" || kind === "note") {
    show("idle");
    hint = text;
    announce(text);
    doneTimer = setTimeout(() => {
      show(voice ? "listening" : "idle");
    }, 5000);
    return refresh();
  }
  if (kind === "reply") {
    show(voice ? "listening" : "idle");
    showReply(text);
    return announce(text);
  }
  show("done", text);
  doneTimer = setTimeout(() => {
    if (mode === "done") show(voice ? "listening" : "idle");
  }, 2000);
}

panel.onmouseenter = () => {
  over = true;
  refresh();
};
panel.onmouseleave = () => {
  over = false;
  refresh();
};
input.oninput = () => {
  refresh();
  if (!prefs?.wayland && input.value.length === 1) sky.send("warm");
};
$("gear").onfocus = () => {
  over = true;
  refresh();
};
$("gear").onblur = () => {
  over = panel.matches(":hover");
  refresh();
};
function release() {
  version++;
  releaseDisplay();
}
function releaseDisplay() {
  displayVersion++;
  if (recorder?.state === "recording") recorder.stop();
  for (const item of displayStreams) {
    item.stream?.getTracks().forEach((t) => t.stop());
    if (item.video) item.video.srcObject = null;
  }
  displayStreams = [];
  desktopRect = null;
  frameCanvas.width = 0;
  opening = null;
  openingScreens = null;
}
// Play adjacent PCM chunks on one clock. The browser resamples output to
// the context rate. Only the microphone source is wired into the worklet.
const replySources = new Set();
let nextReply = 0;
function stopReplyAudio() {
  for (const source of replySources) {
    source.stop();
    source.disconnect();
  }
  replySources.clear();
  nextReply = 0;
}
function playReply(bytes) {
  if (
    !voice ||
    !context ||
    mode === "waiting" ||
    !bytes?.byteLength ||
    bytes.byteLength % 2 ||
    nextReply > context.currentTime + 20
  )
    return;
  const pcm = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const buffer = context.createBuffer(1, bytes.byteLength / 2, 24000);
  const samples = buffer.getChannelData(0);
  for (let i = 0; i < samples.length; i++)
    samples[i] = pcm.getInt16(i * 2, true) / 32768;
  const source = context.createBufferSource();
  source.buffer = buffer;
  source.connect(context.destination);
  source.onended = () => {
    replySources.delete(source);
    source.disconnect();
  };
  replySources.add(source);
  const start = Math.max(context.currentTime + 0.025, nextReply);
  source.start(start);
  nextReply = start + buffer.duration;
}
function reset() {
  stopReplyAudio();
  release();
  clearTimeout(audioTimer);
  context?.close();
  context = null;
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
  voice = audioReady = busy = muted = false;
  if (!["idle", "done", "paused"].includes(mode)) show("idle");
  refresh();
}
async function startVoice(automatic) {
  const v = version;
  const session = await sky.invoke("voice", automatic);
  if (v !== version || !session) return;
  voice = true;
  show("working", tr("Starting voice…"));
  const openMic = () =>
    navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
      },
    });
  let mic;
  try {
    mic = await openMic();
  } catch (error) {
    // A wake listener may still be releasing the device. Retry once only
    // on transient hardware errors. Never repeat a permission request.
    if (!["AbortError", "NotReadableError"].includes(error.name)) throw error;
    await new Promise((resolve) => setTimeout(resolve, 250));
    if (v !== version) return;
    mic = await openMic();
  }
  if (v !== version) {
    mic.getTracks().forEach((t) => t.stop());
    return;
  }
  stream = mic;
  function audioFailed() {
    if (v !== version) return;
    sky.send("stop", "microphone");
    // Drop queued audio and release capture before the main process replies.
    reset();
  }
  const track = mic.getAudioTracks()[0];
  if (!track || track.readyState === "ended") return audioFailed();
  track.onended = audioFailed;
  // Even complete silence produces a block every 20 ms. Start the deadline
  // after permission is granted, and avoid scheduling a timer per block.
  let lastBlock = performance.now();
  function checkAudio() {
    if (v !== version) return;
    const remaining = 5000 - (performance.now() - lastBlock);
    if (remaining <= 0) return audioFailed();
    audioTimer = setTimeout(checkAudio, remaining);
  }
  checkAudio();
  const rate = session.rate || 24000;
  context = new AudioContext({ sampleRate: rate });
  await context.audioWorklet.addModule("audio.js");
  if (v !== version) return;
  const processor = new AudioWorkletNode(context, "pcm");
  processor.onprocessorerror = audioFailed;
  processor.port.onmessage = ({ data }) => {
    if (!voice || v !== version) return;
    if (data?.byteLength !== rate / 25) return audioFailed();
    lastBlock = performance.now();
    if (!audioReady) {
      audioReady = true;
      show("listening");
    }
    wave.set(loudness(data));
    sky.send("audio", data);
  };
  context
    .createMediaStreamSource(stream)
    .connect(processor)
    .connect(context.destination);
  await context.resume();
  if (v === version && session.capture) await capture(session.screens);
}
$("command").onsubmit = async (e) => {
  e.preventDefault();
  if (input.value.trim()) {
    clearTimeout(startErrorTimer);
    closeSheet();
    sky.send("command", input.value);
    input.value = "";
    refresh();
  } else if (prefs?.wayland || prefs?.voice === false) return;
  else if (voice) sky.send("stop");
  else await beginVoice();
};
// A second press while voice is still connecting would open another
// microphone that Stop never releases.
let starting;
// Stop clears the bar before a startup error shows. Only a new message or
// request may replace that error.
let startErrorTimer;
async function beginVoice(automatic = false) {
  if (starting === version) return;
  clearTimeout(startErrorTimer);
  if ($("sheet").dataset.kind === "offer") closeSheet();
  const requested = (starting = version);
  try {
    await startVoice(automatic);
  } catch (e) {
    // Stop can close the AudioContext while addModule is still loading.
    // A cancelled start must never shut down the next recording.
    if (requested !== version) return;
    sky.send("stop");
    startErrorTimer = setTimeout(() => fail(e), 60);
  } finally {
    if (starting === requested) starting = undefined;
  }
}
$("stop").onclick = () => sky.send("stop");
$("carry").onclick = () => sky.send("next", "carry");
document.onkeydown = (e) => {
  if (e.isComposing || e.key !== "Escape") return;
  if (!$("settings").hidden) settingsBack();
  else if (!$("sheet").hidden) {
    const { kind } = $("sheet").dataset;
    if (kind === "notice") sky.send("next", "dismiss");
    if (kind === "offer") sky.send("next", "daily:later");
    closeSheet();
    refresh();
  } else sky.send("hide");
};
function capture(screens) {
  const key = screenKey(screens);
  if (opening && openingScreens === key) return opening;
  if (opening) releaseDisplay();
  const v = displayVersion;
  openingScreens = key;
  const targets =
    screens?.displays?.length > 1
      ? screens.displays
      : [screens?.displays?.[0] || null];
  opening = (async () => {
    const opened = [];
    try {
      for (const target of targets) {
        const s = await navigator.mediaDevices.getDisplayMedia({
          video: { frameRate: 24 },
          audio: false,
        });
        if (v !== displayVersion) {
          s.getTracks().forEach((t) => t.stop());
          throw Error("Cancelled");
        }
        const vid = document.createElement("video");
        vid.muted = true;
        s.getVideoTracks()[0].onended = () => {
          if (displayStreams.some((item) => item.stream === s))
            sky.send("stop");
        };
        vid.srcObject = s;
        await vid.play();
        if (
          typeof vid.addEventListener === "function" &&
          (!vid.videoWidth || vid.readyState < 2)
        ) {
          await new Promise((resolve) => {
            const done = () => {
              clearTimeout(timer);
              resolve();
            };
            const timer = setTimeout(done, 500);
            vid.addEventListener("loadeddata", done, { once: true });
          });
        }
        opened.push({ stream: s, video: vid, bounds: target?.bounds || null });
      }
      if (v !== displayVersion) {
        for (const item of opened)
          item.stream.getTracks().forEach((t) => t.stop());
        throw Error("Cancelled");
      }
      displayStreams = opened;
      desktopRect = screens?.bounds || null;
    } catch (e) {
      for (const item of opened) {
        item.stream?.getTracks().forEach((t) => t.stop());
        if (item.video) item.video.srcObject = null;
      }
      if (v === displayVersion) {
        opening = null;
        openingScreens = null;
      }
      throw e;
    }
  })();
  return opening;
}
const frameCanvas = document.createElement("canvas");
const GRID_COLORS = ["#22d3ee", "#f59e0b", "#34d399", "#a78bfa"];
function drawScreenGrid(ctx, fw, fh, grid) {
  if (!ctx || !grid?.displays?.length) return;
  ctx.save?.();
  for (const d of grid.displays) {
    const color = GRID_COLORS[d.index % GRID_COLORS.length];
    const dx = (d.norm.left * fw) / 1000;
    const dy = (d.norm.top * fh) / 1000;
    const dw = (d.norm.width * fw) / 1000;
    const dh = (d.norm.height * fh) / 1000;
    const cw = dw / d.cols;
    const ch = dh / d.rows;
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.globalAlpha = 0.75;
    ctx.strokeRect?.(dx + 1, dy + 1, dw - 2, dh - 2);
    ctx.lineWidth = 1;
    ctx.globalAlpha = 0.45;
    ctx.beginPath?.();
    for (let c = 0; c <= d.cols; c++) {
      const x = Math.round(dx + c * cw) + 0.5;
      ctx.moveTo?.(x, dy);
      ctx.lineTo?.(x, dy + dh);
    }
    for (let r = 0; r <= d.rows; r++) {
      const y = Math.round(dy + r * ch) + 0.5;
      ctx.moveTo?.(dx, y);
      ctx.lineTo?.(dx + dw, y);
    }
    ctx.stroke?.();
    ctx.globalAlpha = 1;
    const fontSize = Math.max(
      10,
      Math.min(15, Math.floor(Math.min(ch * 0.28, cw * 0.36))),
    );
    ctx.font = `bold ${fontSize}px ui-monospace, SFMono-Regular, Consolas, monospace`;
    ctx.textBaseline = "top";
    const padX = 2;
    const pillH = fontSize + 2;
    let id = d.startCell;
    for (let r = 0; r < d.rows; r++) {
      for (let c = 0; c < d.cols; c++) {
        const label = String(id++);
        const textW =
          ctx.measureText?.(label)?.width ||
          label.length * Math.round(fontSize * 0.6);
        const px = Math.round(dx + c * cw) + 1;
        const py = Math.round(dy + r * ch) + 1;
        const pw = Math.min(
          Math.max(1, Math.floor(cw) - 2),
          Math.ceil(textW + padX * 2),
        );
        ctx.fillStyle = "rgba(2, 6, 23, 0.88)";
        ctx.fillRect(px, py, pw, pillH);
        ctx.fillStyle = color;
        ctx.fillText?.(label, px + padX, py + 1);
      }
    }
  }
  ctx.restore?.();
}
function drawDebugOverlay(ctx, fw, fh, info = {}) {
  if (!ctx) return;
  if (info.grid?.displays?.length) drawScreenGrid(ctx, fw, fh, info.grid);
  ctx.save?.();
  const toPx = (pt) => ({
    x: (pt.x * fw) / 1000,
    y: (pt.y * fh) / 1000,
  });
  const drawCross = (pt, color, radius, dashed, tag) => {
    if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) return;
    const { x, y } = toPx(pt);
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.setLineDash?.(dashed ? [6, 4] : []);
    ctx.beginPath?.();
    ctx.arc?.(x, y, radius, 0, Math.PI * 2);
    ctx.moveTo?.(x - radius - 8, y);
    ctx.lineTo?.(x + radius + 8, y);
    ctx.moveTo?.(x, y - radius - 8);
    ctx.lineTo?.(x, y + radius + 8);
    ctx.stroke?.();
    ctx.setLineDash?.([]);
    if (tag) {
      ctx.font = "bold 12px ui-monospace, SFMono-Regular, Consolas, monospace";
      ctx.textBaseline = "top";
      const tw = ctx.measureText?.(tag)?.width || tag.length * 7;
      const tx = Math.max(2, Math.min(fw - tw - 10, x + radius + 6));
      const ty = Math.max(2, Math.min(fh - 18, y - 8));
      ctx.fillStyle = "rgba(15, 23, 42, 0.85)";
      ctx.fillRect(tx, ty, Math.ceil(tw + 8), 16);
      ctx.fillStyle = color;
      ctx.fillText?.(tag, tx + 4, ty + 2);
    }
  };
  if (info.selectedCell) {
    const sc = info.selectedCell;
    const sx = (sc.left * fw) / 1000;
    const sy = (sc.top * fh) / 1000;
    const sw = (sc.width * fw) / 1000;
    const sh = (sc.height * fh) / 1000;
    ctx.fillStyle = "rgba(250, 204, 21, 0.22)";
    ctx.fillRect(sx, sy, sw, sh);
    ctx.strokeStyle = "#facc15";
    ctx.lineWidth = 2;
    ctx.strokeRect?.(sx, sy, sw, sh);
    const label = `CELL ${sc.id}`;
    ctx.font = "bold 11px ui-monospace, SFMono-Regular, Consolas, monospace";
    ctx.textBaseline = "top";
    const lw = ctx.measureText?.(label)?.width || label.length * 7;
    const lx = Math.max(2, Math.min(fw - lw - 8, sx));
    const ly = sy >= 18 ? sy - 16 : sy + sh + 2;
    ctx.fillStyle = "rgba(15, 23, 42, 0.9)";
    ctx.fillRect(lx, ly, Math.ceil(lw + 6), 14);
    ctx.fillStyle = "#facc15";
    ctx.fillText?.(label, lx + 3, ly + 2);
  }
  if (info.controlBox) {
    const b = info.controlBox;
    ctx.strokeStyle = "#22d3ee";
    ctx.lineWidth = 2;
    ctx.strokeRect?.(
      (b.left * fw) / 1000,
      (b.top * fh) / 1000,
      (b.w * fw) / 1000,
      (b.h * fh) / 1000,
    );
  }
  if (info.intended) drawCross(info.intended, "#facc15", 14, true, "AIM");
  if (info.snapped) drawCross(info.snapped, "#22d3ee", 11, false, "SNAP");
  if (info.actual) drawCross(info.actual, "#ef4444", 8, false, "CLICK");
  const lines = [
    `CMD: ${info.command || "(none)"} | ${info.status || "DEBUG"}`,
    `src=${info.intended?.cell != null ? "cell" : "xy"} cell=${info.intended?.cell ?? "-"} pos=${info.intended?.pos ?? "c"} target=${info.target || "-"} | aim=(${info.intended?.x ?? "-"},${info.intended?.y ?? "-"}) click=(${info.dip?.x ?? "-"},${info.dip?.y ?? "-"}) phys=(${info.phys?.x ?? "-"},${info.phys?.y ?? "-"})`,
  ];
  ctx.font = "bold 13px ui-monospace, SFMono-Regular, Consolas, monospace";
  ctx.textBaseline = "top";
  const bw = Math.min(
    fw - 16,
    Math.max(...lines.map((l) => ctx.measureText?.(l)?.width || l.length * 8)) +
      20,
  );
  ctx.fillStyle = "rgba(15, 23, 42, 0.85)";
  ctx.fillRect(8, 8, bw, 44);
  ctx.fillStyle = "#f8fafc";
  ctx.fillText?.(lines[0], 16, 14);
  ctx.fillStyle = "#cbd5e1";
  ctx.fillText?.(lines[1], 16, 32);
  ctx.restore?.();
}
async function media(kind, arg, fresh = false, screens) {
  if (fresh) {
    // Bind every GNOME recording to a new verified source. Leave the voice
    // session and any newer recording alone on failure or cancellation.
    releaseDisplay();
    const current = displayVersion;
    try {
      return await media(kind, arg, false, screens);
    } finally {
      if (current === displayVersion) releaseDisplay();
    }
  }
  await capture(screens);
  if (kind === "record") {
    const parts = [];
    const blob = await new Promise((resolve, reject) => {
      recorder = new MediaRecorder(displayStreams[0].stream, {
        mimeType: "video/webm",
      });
      const current = recorder;
      current.ondataavailable = (e) => parts.push(e.data);
      current.onerror = () => reject(Error("Recording failed"));
      current.onstop = () => resolve(new Blob(parts));
      current.start();
      setTimeout(() => {
        if (current.state === "recording") current.stop();
      }, arg * 1000);
    });
    return blob.arrayBuffer();
  }
  if (displayStreams.length > 1 && desktopRect) {
    const scale = Math.min(
      1,
      2880 / Math.max(desktopRect.width, desktopRect.height),
    );
    const fw = Math.max(1, Math.round(desktopRect.width * scale));
    const fh = Math.max(1, Math.round(desktopRect.height * scale));
    if (frameCanvas.width !== fw) frameCanvas.width = fw;
    if (frameCanvas.height !== fh) frameCanvas.height = fh;
    const ctx = frameCanvas.getContext("2d");
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, fw, fh);
    for (const item of displayStreams) {
      const b = item.bounds;
      if (!b) continue;
      ctx.drawImage(
        item.video,
        (b.x - desktopRect.x) * scale,
        (b.y - desktopRect.y) * scale,
        b.width * scale,
        b.height * scale,
      );
    }
    if (kind !== "crop") {
      if (kind === "debug_shot") {
        drawDebugOverlay(ctx, fw, fh, arg);
        return frameCanvas.toDataURL("image/jpeg", 0.85);
      }
      const raw = frameCanvas.toDataURL("image/jpeg", 0.84);
      if (arg?.grid?.displays?.length) {
        drawScreenGrid(ctx, fw, fh, arg.grid);
        return { frame: frameCanvas.toDataURL("image/jpeg", 0.84), raw };
      }
      return raw;
    }
    const c = document.createElement("canvas");
    const width = Math.max(1, Math.round((fw * arg.w) / 1000));
    const height = Math.max(1, Math.round((fh * arg.h) / 1000));
    c.width = width;
    c.height = height;
    c.getContext("2d").drawImage(
      frameCanvas,
      (fw * arg.x) / 1000,
      (fh * arg.y) / 1000,
      (fw * arg.w) / 1000,
      (fh * arg.h) / 1000,
      0,
      0,
      width,
      height,
    );
    return c.toDataURL();
  }
  const vid = displayStreams[0].video;
  const { videoWidth: w, videoHeight: h } = vid;
  const c = kind === "crop" ? document.createElement("canvas") : frameCanvas;
  const r = kind === "crop" ? arg : { x: 0, y: 0, w: 1000, h: 1000 };
  const scale = kind === "crop" ? 1 : Math.min(1, 1440 / Math.max(w, h));
  const width = Math.max(1, Math.round(((w * r.w) / 1000) * scale));
  const height = Math.max(1, Math.round(((h * r.h) / 1000) * scale));
  if (c.width !== width) c.width = width;
  if (c.height !== height) c.height = height;
  c.getContext("2d").drawImage(
    vid,
    (w * r.x) / 1000,
    (h * r.y) / 1000,
    (w * r.w) / 1000,
    (h * r.h) / 1000,
    0,
    0,
    c.width,
    c.height,
  );
  if (kind === "crop") return c.toDataURL();
  if (kind === "debug_shot") {
    drawDebugOverlay(c.getContext("2d"), c.width, c.height, arg);
    return c.toDataURL("image/jpeg", 0.85);
  }
  const raw = c.toDataURL("image/jpeg", 0.78);
  if (arg?.grid?.displays?.length) {
    drawScreenGrid(c.getContext("2d"), c.width, c.height, arg.grid);
    return { frame: c.toDataURL("image/jpeg", 0.82), raw };
  }
  return raw;
}
function record(seconds) {
  const started = performance.now();
  const clock = (s) =>
    Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
  const tick = () => {
    said = tr("Recording, {now} of {total}", {
      now: clock(
        Math.min(seconds, Math.floor((performance.now() - started) / 1000)),
      ),
      total: clock(seconds),
    });
    refresh();
  };
  show("recording");
  tick();
  announce(said);
  recordTimer = setInterval(tick, 500);
}
sky.on("ui", async (name, data) => {
  switch (name) {
    case "barHint":
      shortcutHint(data);
      break;
    case "prepare":
      closeSettings();
      closeSheet();
      input.focus();
      break;
    case "prefs":
      applyPrefs(data);
      break;
    case "open":
      openSettings(data);
      break;
    case "focus":
      if ($("settings").hidden) input.focus();
      break;
    case "draft":
      input.value = data;
      refresh();
      break;
    case "listen":
      if (!voice) beginVoice();
      break;
    case "voiceAudio":
      playReply(data);
      break;
    case "silence":
      stopReplyAudio();
      break;
    case "heard":
      if (voice && (mode === "working" || mode === "listening")) {
        said = data;
        refresh();
      }
      break;
    case "review":
      if (data) stopReplyAudio();
      // The question has its own window, right on top of the bar.
      if (data) show("waiting", tr("Waiting for you"));
      else if (mode === "waiting") show(voice ? "listening" : "working");
      break;
    case "status":
      clearTimeout(startErrorTimer);
      if (mode === "waiting" || mode === "recording") break;
      show("working", data);
      break;
    case "listening":
      if (voice) show("listening");
      break;
    case "muted":
      muted = !!data;
      if (mode === "listening") announce(tr(muted ? "Muted" : "Listening"));
      refresh();
      break;
    case "answering": {
      clearTimeout(startErrorTimer);
      // A reply that is still being written.
      mode = "working";
      said = tr("Answering");
      showReply(data);
      break;
    }
    case "partial":
      if (mode === "listening") {
        said = data;
        refresh();
      }
      break;
    case "record":
      record(data);
      break;
    case "end":
      finish(data);
      break;
    case "busy":
      busy = data;
      if (!busy && ["working", "recording", "waiting"].includes(mode))
        show(voice ? "listening" : "idle");
      refresh();
      break;
    case "offer":
      offer(data);
      break;
    case "update":
      // Progress stays where it is. Closing it doesn't stop the download.
      if ($("sheet").dataset.kind === "update")
        $("sheet").querySelector(".prog i").style.width = data.percent + "%";
      else if (!data.percent) {
        notice({ ...data, progress: 0 });
        $("sheet").dataset.kind = "update";
      }
      break;
    case "reset":
      reset();
      break;
    case "release":
      release();
      break;
    case "cancel":
      stopReplyAudio();
      if (recorder?.state === "recording") recorder.stop();
      break;
    case "media":
      try {
        sky.send(
          "result",
          data.id,
          await media(data.kind, data.arg, data.fresh, data.screens),
        );
      } catch (e) {
        sky.send("result", data.id, null, e.message);
      }
  }
});
