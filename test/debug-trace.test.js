const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const assert = require("node:assert/strict");
const { createDebugTrace } = require("../app/debug-trace");

test("disabled debug trace is a clean no-op", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "unidive-trace-off-"));
  try {
    const trace = createDebugTrace({ rootDir: tmp, enabled: false });
    assert.equal(trace.enabled, false);
    assert.equal(trace.currentDir(), null);
    assert.equal(trace.nextStep(), 0);
    trace.start("click on Alice", "typed");
    trace.log("aim", { x: 100, y: 200 });
    assert.equal(
      trace.saveImage(
        "01_before_normal.jpg",
        "data:image/jpeg;base64," + Buffer.from("fakejpg").toString("base64"),
      ),
      null,
    );
    assert.equal(trace.currentDir(), null);
    assert.equal(trace.nextStep(), 0);
    assert.equal(fs.existsSync(path.join(tmp, "debug-runs")), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("enabled debug trace writes logs, redacts secrets, saves images, and resets steps", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "unidive-trace-on-"));
  try {
    const trace = createDebugTrace({ rootDir: tmp, enabled: true });
    assert.equal(trace.enabled, true);

    const runDir = trace.start("click on Alice", "typed");
    assert.ok(runDir);
    const runsRoot = path.join(tmp, "debug-runs");
    assert.equal(path.dirname(runDir), runsRoot);
    assert.equal(trace.currentDir(), runDir);
    assert.match(
      path.basename(runDir),
      /^\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}_click-on-alice$/,
    );

    const traceLogPath = path.join(runDir, "trace.log");
    const latestLogPath = path.join(runsRoot, "latest.log");
    assert.match(
      fs.readFileSync(traceLogPath, "utf8"),
      /\[RUN START\].*click on Alice/,
    );
    assert.match(
      fs.readFileSync(latestLogPath, "utf8"),
      /\[RUN START\].*click on Alice/,
    );

    trace.log("aim", {
      key: "sk-proj-1234567890abcdef",
      google: "AIzaSyExampleKey1234567",
      auth: "Bearer supersecret",
    });

    for (const logPath of [traceLogPath, latestLogPath]) {
      const content = fs.readFileSync(logPath, "utf8");
      assert.doesNotMatch(content, /sk-proj-1234567890abcdef/);
      assert.doesNotMatch(content, /AIzaSyExampleKey1234567/);
      assert.doesNotMatch(content, /supersecret/);
      assert.match(content, /"key":"\[REDACTED\]"/);
      assert.match(content, /"google":"\[REDACTED\]"/);
      assert.match(content, /"auth":"Bearer \[REDACTED\]"/);
    }

    const fakeBytes = Buffer.from("fakejpg");
    const saved = trace.saveImage(
      "01_before_normal.jpg",
      "data:image/jpeg;base64," + fakeBytes.toString("base64"),
    );
    assert.equal(saved, path.join(runDir, "01_before_normal.jpg"));
    assert.deepEqual(fs.readFileSync(saved), fakeBytes);

    assert.equal(trace.nextStep(), 1);
    assert.equal(trace.nextStep(), 2);

    trace.start("second command", "typed");
    assert.equal(trace.nextStep(), 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
