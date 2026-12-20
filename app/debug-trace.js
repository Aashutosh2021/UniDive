const fs = require("node:fs");
const path = require("node:path");

function redact(value) {
  return String(value ?? "")
    .replace(
      /\b(?:sk-[a-zA-Z0-9_-]{8,}|AIza[a-zA-Z0-9_-]{10,}|vck[_-][a-zA-Z0-9_-]{8,}|gh[pousr]_[a-zA-Z0-9_]{8,})\b/g,
      "[REDACTED]",
    )
    .replace(/\bBearer\s+[a-zA-Z0-9._-]+/gi, "Bearer [REDACTED]");
}

function slug(text) {
  return (
    String(text || "cmd")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 32) || "cmd"
  );
}

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`;
}

function noop() {}

function createDebugTrace({ rootDir, enabled = false } = {}) {
  if (!enabled || !rootDir) {
    return {
      enabled: false,
      start: noop,
      log: noop,
      saveImage: () => null,
      nextStep: () => 0,
      currentDir: () => null,
    };
  }
  const baseDir = path.join(rootDir, "debug-runs");
  const latestLog = path.join(baseDir, "latest.log");
  let runDir = null;
  let stepCount = 0;

  function ensureRun(command = "session", source = "auto") {
    if (runDir) return runDir;
    try {
      fs.mkdirSync(baseDir, { recursive: true });
      let dir = path.join(baseDir, `${stamp()}_${slug(command)}`);
      let i = 2;
      while (fs.existsSync(dir)) {
        dir = path.join(baseDir, `${stamp()}_${slug(command)}_${i++}`);
      }
      fs.mkdirSync(dir, { recursive: true });
      runDir = dir;
      stepCount = 0;
      const line = `[${new Date().toISOString()}] [RUN START] source=${source} cmd=${JSON.stringify(redact(command))}\n`;
      fs.appendFileSync(path.join(runDir, "trace.log"), line, "utf8");
      fs.writeFileSync(latestLog, line, "utf8");
      console.log(
        `[unidive-debug] run=${path.basename(runDir)} | ${redact(command)}`,
      );
    } catch {}
    return runDir;
  }

  function start(command, source = "cmd") {
    runDir = null;
    stepCount = 0;
    return ensureRun(command, source);
  }

  function log(stage, data) {
    try {
      const dir = ensureRun();
      if (!dir) return;
      const payload =
        data === undefined
          ? ""
          : " " +
            redact(
              typeof data === "string" ? data : JSON.stringify(data),
            ).slice(0, 2000);
      const line = `[${new Date().toISOString()}] [${stage}]${payload}\n`;
      fs.appendFileSync(path.join(dir, "trace.log"), line, "utf8");
      fs.appendFileSync(latestLog, line, "utf8");
      console.log(`[unidive-debug] [${stage}]${payload.slice(0, 300)}`);
    } catch {}
  }

  function saveImage(filename, dataUrl) {
    try {
      if (typeof dataUrl !== "string") return null;
      const match = /^data:image\/([a-z0-9+]+);base64,(.+)$/i.exec(dataUrl);
      if (!match) return null;
      const dir = ensureRun();
      if (!dir) return null;
      const safeName = path.basename(String(filename || "shot.jpg"));
      const fullPath = path.join(dir, safeName);
      fs.writeFileSync(fullPath, Buffer.from(match[2], "base64"));
      log("screenshot", { file: safeName, bytes: fs.statSync(fullPath).size });
      return fullPath;
    } catch {
      return null;
    }
  }

  return {
    enabled: true,
    start,
    log,
    saveImage,
    nextStep: () => ++stepCount,
    currentDir: () => runDir,
  };
}

module.exports = { createDebugTrace };
