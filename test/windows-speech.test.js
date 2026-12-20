const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { PassThrough } = require("node:stream");
const { WindowsSpeechServer, extractWav } = require("../app/windows-speech");
const { usePackagedWhisper, transcribe } = require("../app/local-services");
const { wave } = require("../app/speech");

function makeWav(dataBytes = 100) {
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write("WAVE", 8, "ascii");
  buf.write("fmt ", 12, "ascii");
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(16000, 24);
  buf.writeUInt32LE(32000, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(dataBytes, 40);
  return buf;
}

test("extractWav handles raw WAV, multipart WAV, and invalid buffers", () => {
  const wav = makeWav(64);
  assert.deepEqual(extractWav(wav), wav);

  const prefix = Buffer.from(
    '--bound\r\nContent-Disposition: form-data; name="file"; filename="a.wav"\r\nContent-Type: audio/wav\r\n\r\n',
  );
  const suffix = Buffer.from("\r\n--bound--\r\n");
  const multipart = Buffer.concat([prefix, wav, suffix]);
  assert.deepEqual(extractWav(multipart), wav);

  assert.equal(extractWav(Buffer.alloc(0)), null);
  assert.equal(extractWav(Buffer.alloc(43)), null);
  assert.equal(extractWav("not a buffer"), null);

  const noRiff = Buffer.alloc(64);
  noRiff.write("XXXX", 0, "ascii");
  noRiff.write("WAVE", 8, "ascii");
  assert.equal(extractWav(noRiff), null);

  const noWave = Buffer.alloc(64);
  noWave.write("RIFF", 0, "ascii");
  noWave.writeUInt32LE(56, 4);
  noWave.write("AVI ", 8, "ascii");
  assert.equal(extractWav(noWave), null);

  const tinyRiff = Buffer.alloc(64);
  tinyRiff.write("RIFF", 0, "ascii");
  tinyRiff.writeUInt32LE(35, 4);
  tinyRiff.write("WAVE", 8, "ascii");
  assert.equal(extractWav(tinyRiff), null);
});

test("WindowsSpeechServer prefers healthy external whisper-server without spawning PowerShell", async (t) => {
  let spawned = false;
  const externalUrl = "http://127.0.0.1:8178";
  const server = new WindowsSpeechServer({
    externalUrl,
    spawn: () => {
      spawned = true;
      throw Error("PowerShell should not be spawned");
    },
    request: async (url) => {
      assert.equal(url, externalUrl + "/health");
      return {
        ok: true,
        json: async () => ({ status: "ok" }),
      };
    },
  });
  t.after(() => server.close());

  const url = await server.start();
  assert.equal(url, externalUrl);
  assert.equal(spawned, false);
});

test("WindowsSpeechServer serves loopback endpoints with mocked worker and cleans up on close", async (t) => {
  let killed = false;
  const child = new EventEmitter();
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.kill = () => {
    killed = true;
  };

  let buf = "";
  child.stdin.on("data", (chunk) => {
    buf += chunk.toString("utf8");
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line) child.stdout.write('{"text":"open chrome"}\n');
    }
  });

  const server = new WindowsSpeechServer({
    spawn: () => {
      setImmediate(() => child.stdout.write("READY\n"));
      return child;
    },
    request: async () => {
      throw Error("no external");
    },
  });
  t.after(() => server.close());

  const url = await server.start();
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{32}$/);

  const healthRes = await fetch(url + "/health");
  assert.equal(healthRes.status, 200);
  assert.deepEqual(await healthRes.json(), { status: "ok" });

  const form = new FormData();
  form.append(
    "file",
    new Blob([makeWav(160)], { type: "audio/wav" }),
    "command.wav",
  );
  const inferRes = await fetch(url + "/inference", {
    method: "POST",
    body: form,
  });
  assert.equal(inferRes.status, 200);
  assert.deepEqual(await inferRes.json(), { text: "open chrome" });

  const notFoundRes = await fetch(url + "/unknown");
  assert.equal(notFoundRes.status, 404);

  server.close();
  assert.equal(killed, true);
  assert.equal(server.closed, true);
  assert.equal(server.url, null);
  assert.equal(server.server, null);
});

test(
  "WindowsSpeechServer transcribes silent 16 kHz WAV via real PowerShell System.Speech worker",
  { skip: process.platform !== "win32" },
  async (t) => {
    const server = new WindowsSpeechServer({
      request: async () => {
        throw Error("no external");
      },
    });
    usePackagedWhisper(server);
    t.after(() => {
      usePackagedWhisper(null);
      server.close();
    });

    const text = await transcribe(
      wave(Buffer.alloc(32000), 16000),
      fetch,
      new AbortController().signal,
      "en",
    );
    assert.equal(text, "");
  },
);
