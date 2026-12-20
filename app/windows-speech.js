const childProcess = require("node:child_process");
const { randomBytes } = require("node:crypto");
const http = require("node:http");
const { join } = require("node:path");
const readline = require("node:readline");

const MAX_BODY_BYTES = 16 * 1024 * 1024;
const workerScript = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$writer = [IO.StreamWriter]::new([Console]::OpenStandardOutput(), [Text.UTF8Encoding]::new($false))
$writer.AutoFlush = $true
Add-Type -AssemblyName System.Speech
$engine = [System.Speech.Recognition.SpeechRecognitionEngine]::new()
$engine.LoadGrammar([System.Speech.Recognition.DictationGrammar]::new())
$writer.WriteLine('READY')
try {
  while ($null -ne ($line = [Console]::ReadLine())) {
    if ($line -eq '') { continue }
    $parts = New-Object System.Collections.Generic.List[string]
    try {
      $bytes = [Convert]::FromBase64String($line)
      $ms = [IO.MemoryStream]::new($bytes)
      try {
        $engine.SetInputToWaveStream($ms)
        while ($null -ne ($res = $engine.Recognize())) {
          if ($res.Text -and $res.Confidence -ge 0.25) {
            [void]$parts.Add($res.Text)
          }
        }
      } finally {
        $ms.Dispose()
      }
    } catch {}
    $text = ($parts -join ' ').Trim()
    $json = ConvertTo-Json -InputObject @{ text = $text } -Compress
    $writer.WriteLine($json)
  }
} finally {
  $engine.Dispose()
}
`;

// Locate the RIFF....WAVE payload inside a raw WAV or multipart/form-data body.
function extractWav(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 44) return null;
  let offset = 0;
  while (offset + 12 <= buffer.length) {
    const start = buffer.indexOf("RIFF", offset, "ascii");
    if (start < 0 || start + 12 > buffer.length) return null;
    if (buffer.toString("ascii", start + 8, start + 12) === "WAVE") {
      const riffSize = buffer.readUInt32LE(start + 4) + 8;
      if (riffSize < 44) return null;
      const end = Math.min(buffer.length, start + riffSize);
      return buffer.subarray(start, end);
    }
    offset = start + 4;
  }
  return null;
}

// Loopback fallback backed by Windows System.Speech when no local whisper-server
// is packaged or running on port 8178.
class WindowsSpeechServer {
  constructor({
    spawn = childProcess.spawn,
    request = fetch,
    externalUrl = "http://127.0.0.1:8178",
    probeMs = 400,
  } = {}) {
    this.spawn = spawn;
    this.request = request;
    this.externalUrl = externalUrl;
    this.probeMs = probeMs;
    this.incomplete = false;
    this.closed = false;
    this.url = null;
    this.server = null;
    this.worker = null;
    this.workerReady = null;
    this.pending = null;
    this.queue = Promise.resolve();
    this.starting = null;
  }

  start() {
    if (this.closed) return Promise.reject(Error("UniDive is closing."));
    if (this.url) return Promise.resolve(this.url);
    this.starting ??= this.launch().finally(() => {
      this.starting = null;
    });
    return this.starting;
  }

  async probeExternal() {
    try {
      const res = await this.request(this.externalUrl + "/health", {
        redirect: "error",
        signal: AbortSignal.timeout(this.probeMs),
      });
      if (!res?.ok) return false;
      const data = await res.json().catch(() => null);
      return data?.status === "ok";
    } catch {
      return false;
    }
  }

  async ensureWorker() {
    if (this.closed) throw Error("UniDive is closing.");
    if (this.workerReady) return this.workerReady;
    const ready = new Promise((resolve, reject) => {
      const { SystemRoot = "C:\\Windows", TEMP, TMP } = process.env;
      const ps = join(
        SystemRoot,
        "System32",
        "WindowsPowerShell",
        "v1.0",
        "powershell.exe",
      );
      let settled = false;
      const child = this.spawn(
        ps,
        ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", workerScript],
        {
          shell: false,
          windowsHide: true,
          stdio: ["pipe", "pipe", "ignore"],
          env: { SystemRoot, WINDIR: SystemRoot, TEMP, TMP },
        },
      );
      this.worker = child;
      const fail = (err) => {
        if (this.worker === child) {
          this.worker = null;
          this.workerReady = null;
        }
        const pending = this.pending;
        this.pending = null;
        if (pending) pending.reject(err);
        if (!settled) {
          settled = true;
          reject(err);
        }
      };
      child.once("error", fail);
      child.once("exit", (code) =>
        fail(Error(`Windows speech worker exited with ${code}.`)),
      );
      child.stdin?.on("error", () => {});
      readline.createInterface({ input: child.stdout }).on("line", (line) => {
        if (this.worker !== child) return;
        const trimmed = line.trim();
        if (!settled) {
          if (trimmed === "READY") {
            settled = true;
            resolve(child);
          }
          return;
        }
        const pending = this.pending;
        this.pending = null;
        if (!pending) return;
        try {
          const parsed = JSON.parse(trimmed);
          pending.resolve(typeof parsed?.text === "string" ? parsed.text : "");
        } catch {
          pending.resolve("");
        }
      });
    });
    this.workerReady = ready;
    return ready;
  }

  recognize(wav) {
    const task = this.queue.then(async () => {
      if (this.closed) throw Error("UniDive is closing.");
      const child = await this.ensureWorker();
      if (this.closed || this.worker !== child)
        throw Error("UniDive is closing.");
      return new Promise((resolve, reject) => {
        this.pending = { resolve, reject };
        child.stdin.write(wav.toString("base64") + "\n");
      });
    });
    this.queue = task.catch(() => {});
    return task;
  }

  async launch() {
    if (await this.probeExternal()) {
      return (this.url = this.externalUrl);
    }
    if (this.closed) throw Error("UniDive is closing.");
    await this.ensureWorker();
    if (this.closed) throw Error("UniDive is closing.");
    const prefix = "/" + randomBytes(16).toString("hex");
    const server = http.createServer((req, res) => {
      const send = (status, body) => {
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(JSON.stringify(body));
      };
      if (req.method === "GET" && req.url === prefix + "/health") {
        return send(200, { status: "ok" });
      }
      if (req.method === "POST" && req.url === prefix + "/inference") {
        const chunks = [];
        let size = 0;
        let tooLarge = false;
        req.on("data", (chunk) => {
          size += chunk.length;
          if (size > MAX_BODY_BYTES) {
            tooLarge = true;
            chunks.length = 0;
            req.destroy();
            return;
          }
          chunks.push(chunk);
        });
        req.on("end", async () => {
          if (tooLarge) return;
          const wav = extractWav(Buffer.concat(chunks));
          if (!wav) return send(400, { error: "Missing WAV audio." });
          try {
            const text = await this.recognize(wav);
            send(200, { text });
          } catch {
            send(500, { error: "Speech recognition failed." });
          }
        });
        req.on("error", () => {
          if (!res.headersSent)
            send(tooLarge ? 413 : 400, { error: "Invalid audio request." });
        });
        return;
      }
      send(404, { error: "Not found." });
    });
    this.server = server;
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const { port } = server.address();
    return (this.url = `http://127.0.0.1:${port}${prefix}`);
  }

  close() {
    this.closed = true;
    this.url = null;
    const pending = this.pending;
    this.pending = null;
    if (pending) pending.reject(Error("UniDive is closing."));
    const worker = this.worker;
    this.worker = null;
    this.workerReady = null;
    worker?.stdin?.end();
    worker?.kill();
    const server = this.server;
    this.server = null;
    server?.close();
  }
}

module.exports = { WindowsSpeechServer, extractWav };
