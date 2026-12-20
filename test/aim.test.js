const test = require("node:test");
const assert = require("node:assert/strict");
const { validate } = require("../app/commands");
const { Guard } = require("../app/controls/guard");
const {
  controlMap,
  aim,
  findLabel,
  nameScore,
} = require("../app/controls/map");
const { Access } = require("../app/controls/platform");

// YouTube's header as Windows UI Automation reported it on a 1920 x 1200
// display at 150% scaling, in physical pixels.
const bounds = { x: 0, y: 0, width: 1920, height: 1200 };
const control = (n, role, name, x, y, width, height) => ({
  id: String(n).repeat(64),
  role,
  name,
  x,
  y,
  width,
  height,
});
const header = [
  control(1, "field", "Search", 515, 159, 773, 36),
  control(2, "button", "Search", 1294, 147, 96, 60),
  control(3, "button", "Search with your voice", 1414, 147, 60, 60),
  control(4, "button", "Create", 1573, 147, 155, 60),
  control(5, "button", "More actions", 600, 600, 60, 60),
  control(6, "button", "More actions", 780, 600, 60, 60),
];
const items = controlMap({ window: "w", controls: header }, bounds);
// Model coordinates are 0–1000 on each axis.
const at = (px, py, target) => ({
  action: "click",
  x: (px * 1000) / bounds.width,
  y: (py * 1000) / bounds.height,
  ...(target ? { target } : {}),
});
const pixels = (r) => ({
  x: Math.round((r.x * bounds.width) / 1000),
  y: Math.round((r.y * bounds.height) / 1000),
});

test("text fields are listed, and a named button still wins a label lookup", () => {
  assert.equal(items.length, header.length);
  assert.equal(items[0].role, "field");
  assert.equal(findLabel(items, { label: "Search" }).role, "button");
  assert.equal(findLabel(items, { label: "search field" }).role, "field");
});

test("a click that lands on the microphone moves to the Search button it named", () => {
  const r = aim(items, at(1420, 180, "Search"), bounds);
  assert.equal(r.item.target.control.id, header[1].id);
  assert.deepEqual(pixels(r), { x: 1342, y: 177 });
});

test("a click just below the search box goes into the box", () => {
  const r = aim(items, at(700, 205, "Search"), bounds);
  assert.equal(r.item.role, "field");
  assert.equal(pixels(r).y, 177);
});

test("a click inside a text field keeps its horizontal position", () => {
  const r = aim(items, at(700, 162), bounds);
  assert.equal(r.item.role, "field");
  assert.deepEqual(pixels(r), { x: 700, y: 177 });
});

test("a click on a button's edge moves to its center", () => {
  const r = aim(items, at(1577, 150), bounds);
  assert.equal(r.item.target.control.id, header[3].id);
  assert.deepEqual(pixels(r), { x: 1651, y: 177 });
});

test("names match whole words and ignore case and punctuation", () => {
  assert.equal(
    aim(items, at(1440, 160, "search with your VOICE!"), bounds).item.target
      .control.id,
    header[2].id,
  );
  assert.equal(
    aim(items, at(1640, 210, "Create button"), bounds).item.target.control.id,
    header[3].id,
  );
});

test("clicks are never moved by guesswork", () => {
  // Empty space with no name, or a name that matches nothing nearby.
  assert.equal(aim(items, at(300, 900), bounds), null);
  assert.equal(aim(items, at(300, 900, "Subscribe"), bounds), null);
  // A matching name far from the model's point is a different control.
  assert.equal(aim(items, at(1300, 1000, "Search"), bounds), null);
  // Two equally close controls with the same name stay ambiguous.
  assert.equal(aim(items, at(720, 630, "More actions"), bounds), null);
  // A close but unique match is taken.
  assert.equal(
    aim(items, at(670, 630, "More actions"), bounds).item.target.control.id,
    header[4].id,
  );
});

test("an exact name a little further away is found when it is clearly closest", () => {
  // Too far for a nearby match, but the only "Create" on screen.
  const create = aim(items, at(1250, 400, "Create"), bounds);
  assert.equal(create.item.target.control.id, header[3].id);
  assert.equal(create.named, true);
  assert.deepEqual(pixels(create), { x: 1651, y: 177 });
  // Of two far controls with the same name, the clearly closer one wins.
  assert.equal(
    aim(items, at(450, 900, "More actions"), bounds).item.target.control.id,
    header[4].id,
  );
  // Equally far apart stays ambiguous, and a partial name is not enough.
  assert.equal(aim(items, at(720, 900, "More actions"), bounds), null);
  assert.equal(aim(items, at(1250, 400, "Create something"), bounds), null);
});

test("the guard aims with the local snapshot and leaves other steps alone", async () => {
  const guard = new Guard({
    bounds: () => bounds,
    access: new Access(
      {
        snapshot: () => ({ window: "w", controls: header }),
        press: () => false,
        matches: () => true,
      },
      120,
    ),
    read: async () => "frame",
    patchMatches: () => true,
    approve: async () => true,
    showLabel: () => {},
    delay: async () => {},
  });
  const miss = at(1420, 180, "Search");
  // No screen observed yet: nothing to aim with.
  assert.equal(await guard.aim(miss), miss);
  await guard.observe("frame");
  assert.deepEqual(pixels(await guard.aim(miss)), { x: 1342, y: 177 });
  const type = { action: "type", text: "hi" };
  assert.equal(await guard.aim(type), type);
});

test("a click target is optional, cleaned and kept only for clicks", () => {
  const [click, type] = validate([
    { action: "click", x: 1, y: 2, target: "  Search‮\n " },
    { action: "type", text: "x", target: "Search" },
  ]);
  assert.equal(click.target, "Search");
  assert.equal("target" in type, false);
  const [bad] = validate([{ action: "click", x: 1, y: 2, target: 42 }]);
  assert.equal("target" in bad, false);
});

// A guard whose first look at the screen no longer matches what the model saw.
function moved({ matches = () => true } = {}) {
  let looks = 0;
  const guard = new Guard({
    bounds: () => bounds,
    access: new Access(
      {
        snapshot: () => ({ window: "w", controls: header }),
        press: () => false,
        matches,
      },
      120,
    ),
    read: async () => "frame-" + ++looks,
    // Only the very first comparison sees a change.
    patchMatches: (a) => a !== "model-frame",
    approve: async () => true,
    showLabel: () => {},
    delay: async () => {},
    reviewMode: () => "matters",
  });
  return guard;
}

test("when the page moved, the guard looks again and finds the named control", async () => {
  const guard = moved();
  await guard.observe("model-frame");
  const step = at(1420, 180, "Search");
  const result = await guard.before(step, async () => {}, { usePointer: true });
  assert.equal(result.target.control.id, header[1].id);
  assert.deepEqual(pixels(result.step), { x: 1342, y: 177 });
  assert.notEqual(result.frame, "model-frame");
});

test("without a name, or after the person approved, a change still stops the click", async () => {
  const { Changed } = require("../app/controls/guard");
  const guard = moved();
  await guard.observe("model-frame");
  await assert.rejects(
    guard.before({ ...at(300, 900), effect: "none" }, async () => {}, {
      usePointer: true,
    }),
    (e) => e instanceof Changed && e.changed === true,
  );
  const asked = moved();
  await asked.observe("model-frame");
  await assert.rejects(
    asked.before(at(1420, 180, "Search"), async () => {}, {
      usePointer: true,
      requireReview: true,
    }),
    (e) => e.changed === true,
  );
});

test("a failed accessibility check falls back to the picture at the click", async () => {
  const guard = moved({ matches: () => false });
  const target = { window: "w", control: header[1] };
  // The picture still matches: click.
  await guard.recheck({ target, frame: "frame-a" }, at(1342, 177), {
    x: 1342,
    y: 177,
  });
  // The picture changed too: stop.
  await assert.rejects(
    guard.recheck({ target, frame: "model-frame" }, at(1342, 177), {
      x: 1342,
      y: 177,
    }),
    (e) => e.changed === true,
  );
});

test("controlMap converts physical UIA rects via bounds.toDip while keeping raw target", () => {
  const mixedBounds = {
    x: 0,
    y: 0,
    width: 3456,
    height: 1080,
    toDip: ({ x, y, width, height }) => ({
      x: Math.max(0, x / 1.25),
      y: Math.max(0, y / 1.25),
      width: Math.min(3456, (x + width) / 1.25) - Math.max(0, x / 1.25),
      height: Math.min(1080, (y + height) / 1.25) - Math.max(0, y / 1.25),
    }),
  };
  const raw = control(7, "button", "Close (Ctrl+F4)", 3750, 0, 100, 50);
  const mapped = controlMap({ window: "w2", controls: [raw] }, mixedBounds);
  assert.equal(mapped.length, 1);
  assert.deepEqual(mapped[0].target.control, raw);
  assert.equal(Math.round(mapped[0].left), Math.round((3000 * 1000) / 3456));
  assert.equal(nameScore("Close (Ctrl+F4)", "Close button"), 2);
  assert.equal(nameScore("Create", "Create something"), 2);
});

test("aim caps reach on wide multi-monitor bounds", () => {
  const wide = { x: 0, y: 0, width: 3456, height: 1080 };
  const btn = control(8, "button", "Close", 1000, 100, 50, 40);
  const mapped = controlMap({ window: "w3", controls: [btn] }, wide);
  // 300px away exceeds the 240px nearby cap, while exact-name far match allows <= 480px.
  assert.equal(
    aim(
      mapped,
      {
        action: "click",
        x: (1600 * 1000) / wide.width,
        y: (120 * 1000) / wide.height,
        target: "Close",
      },
      wide,
    ),
    null,
  );
  assert.equal(
    aim(
      mapped,
      {
        action: "click",
        x: (1300 * 1000) / wide.width,
        y: (120 * 1000) / wide.height,
        target: "Close",
      },
      wide,
    ).item.target.control.id,
    btn.id,
  );
});

test("Guard.aim falls back to nearby lookup for unfocused or second-monitor controls", async () => {
  const wide = {
    x: 0,
    y: 0,
    width: 3456,
    height: 1080,
    toPhysical: (p) => p,
    toDip: (r) => r,
  };
  const second = control(9, "button", "Save", 2500, 300, 100, 40);
  const calls = [];
  const guard = new Guard({
    bounds: () => wide,
    access: new Access(
      {
        snapshot: () => ({ window: "w1", controls: [] }),
        nearby: (opts) => {
          calls.push(opts);
          return { window: "w2", controls: [second] };
        },
        press: () => false,
        matches: () => true,
      },
      120,
    ),
    read: async () => "frame",
    patchMatches: () => true,
    approve: async () => true,
    showLabel: () => {},
    delay: async () => {},
  });
  await guard.observe("frame");
  const aimed = await guard.aim({
    action: "click",
    x: (2520 * 1000) / wide.width,
    y: (310 * 1000) / wide.height,
    target: "Save",
  });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].point, { x: 2520, y: 310 });
  assert.equal(Math.round((aimed.x * wide.width) / 1000), 2550);
  assert.equal(Math.round((aimed.y * wide.height) / 1000), 320);
});

test("resolveCell on Display 2 passed to Guard.aim snaps to a nearby Display 2 button", async () => {
  const { buildGrid, resolveCell } = require("../app/screen-grid");
  const displays = [
    { id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 } },
    { id: 2, bounds: { x: 1920, y: 0, width: 1536, height: 864 } },
  ];
  const grid = buildGrid(displays);
  const wide = {
    ...grid.bounds,
    toPhysical: (p) => p,
    toDip: (r) => r,
  };
  const cellPoint = resolveCell(grid, 260, "c");
  const px = (cellPoint.x * wide.width) / 1000;
  const py = (cellPoint.y * wide.height) / 1000;
  // Button slightly offset from the cell center on Display 2.
  const btnX = Math.round(px) + 15;
  const btnY = Math.round(py) - 10;
  const button = control(10, "button", "Submit", btnX - 40, btnY - 20, 80, 40);
  const guard = new Guard({
    bounds: () => wide,
    access: new Access(
      {
        snapshot: () => ({ window: "w1", controls: [] }),
        nearby: () => ({ window: "w2", controls: [button] }),
        press: () => false,
        matches: () => true,
      },
      120,
    ),
    read: async () => "frame",
    patchMatches: () => true,
    approve: async () => true,
    showLabel: () => {},
    delay: async () => {},
  });
  await guard.observe("frame");
  const aimed = await guard.aim({
    action: "click",
    x: cellPoint.x,
    y: cellPoint.y,
    target: "Submit",
  });
  assert.equal(Math.round((aimed.x * wide.width) / 1000), btnX);
  assert.equal(Math.round((aimed.y * wide.height) / 1000), btnY);
});

test("controlMap and aim keep and snap to a WhatsApp listitem chat row", () => {
  const row = control(
    11,
    "listitem",
    "Alice 3:42 PM Hey are you free?",
    40,
    220,
    320,
    72,
  );
  const mapped = controlMap({ window: "wa", controls: [row] }, bounds);
  assert.equal(mapped.length, 1);
  assert.equal(mapped[0].role, "listitem");
  const aimed = aim(mapped, at(120, 250, "Alice"), bounds);
  assert.equal(aimed.item.target.control.id, row.id);
  assert.deepEqual(pixels(aimed), { x: 200, y: 256 });
});

test("cleanName rejects newlines and bidi overrides while controlMap normalizes WhatsApp multiline listitem rows", () => {
  const { cleanName } = require("../app/controls/map");
  assert.equal(cleanName("a\nDelete"), "");
  assert.equal(cleanName("Search\u202e"), "");

  const waRow = control(
    12,
    "listitem",
    "\u200eKumar Ravi 2\r\n12:42 am\r\nhttps://example.com\r\n9876543210\r\n20-masala",
    40,
    220,
    320,
    72,
  );
  const mapped = controlMap({ window: "wa", controls: [waRow] }, bounds);
  assert.equal(mapped.length, 1);
  assert.equal(mapped[0].name, "Kumar Ravi 2 12:42 am 20-masala");
  // Fuzzy target with minor preview misread or trailing "chat" still snaps.
  const fuzzy = aim(
    mapped,
    at(400, 260, "Kumar Ravi 2 12:42 AM 30 of masala"),
    bounds,
  );
  assert.equal(fuzzy.item.target.control.id, waRow.id);
  const chatAlias = aim(mapped, at(400, 260, "Kumar Ravi chat"), bounds);
  assert.equal(chatAlias.item.target.control.id, waRow.id);
  // 2+ word listitem prefix lookup works without relaxing button matching.
  assert.equal(
    findLabel(mapped, { label: "kumar ravi 2" })?.target.control.id,
    waRow.id,
  );
  assert.equal(
    findLabel([{ role: "button", name: "Save as" }], { label: "save" }),
    null,
  );
});

test("Guard.aim falls back to cross-display desktop UIA snapshot and preserves secondary win token", async () => {
  const wide = {
    x: 0,
    y: 0,
    width: 3456,
    height: 1080,
    toPhysical: (p) => p,
    toDip: (r) => r,
  };
  const win1 = "1".repeat(64);
  const win2 = "2".repeat(64);
  const waRow = {
    ...control(13, "listitem", "Kumar Ravi 2 12:42 am", 2000, 220, 320, 72),
    win: win2,
  };
  const ideSearch = control(
    14,
    "tab",
    "Code Search (Ctrl+Shift+F)",
    10,
    80,
    40,
    40,
  );
  const waSearch = {
    ...control(15, "field", "Search", 2000, 100, 260, 36),
    win: win2,
  };
  const guard = new Guard({
    bounds: () => wide,
    access: new Access(
      {
        snapshot: () => ({ window: win1, controls: [ideSearch] }),
        desktop: () => ({
          window: win1,
          controls: [ideSearch, waRow, waSearch],
        }),
        press: () => false,
        matches: () => true,
      },
      120,
    ),
    read: async () => "frame",
    patchMatches: () => true,
    approve: async () => true,
    showLabel: () => {},
    delay: async () => {},
    reviewMode: () => "never",
  });
  await guard.observe("frame");
  // Model mis-guessed Display 1 cell while looking for "Kumar Ravi" on Display 2.
  const aimed = await guard.aim({
    action: "click",
    cell: 70,
    x: 87,
    y: 396,
    target: "Kumar Ravi",
  });
  assert.equal(Math.round((aimed.x * wide.width) / 1000), 2160);
  assert.equal(Math.round((aimed.y * wide.height) / 1000), 256);
  const items = await guard.observation.map;
  assert.equal(
    items.find((i) => i.target.control.id === waRow.id).target.window,
    win2,
  );

  // Exact-name "Search" (score 3) wins over partial "Code Search" (score 2) on desktop snapshot.
  const searchAimed = await guard.aim({
    action: "click",
    x: 237,
    y: 604,
    target: "Search",
  });
  assert.ok(Math.abs((searchAimed.x * wide.width) / 1000 - 2130) <= 2);
  assert.ok(Math.abs((searchAimed.y * wide.height) / 1000 - 118) <= 2);
});

test("Guard.aim allows safe cell click with descriptive target but blocks mismatch when costly or named elsewhere", async () => {
  const safeBtn = control(16, "button", "Aashutosh", 600, 400, 140, 140);
  const delBtn = control(17, "button", "Delete", 600, 400, 140, 140);
  const makeGuard = (controls) =>
    new Guard({
      bounds: () => bounds,
      access: new Access(
        {
          snapshot: () => ({ window: "w", controls }),
          press: () => false,
          matches: () => true,
        },
        120,
      ),
      read: async () => "frame",
      patchMatches: () => true,
      approve: async () => true,
      showLabel: () => {},
      delay: async () => {},
      reviewMode: () => "never",
    });

  const safeGuard = makeGuard([safeBtn]);
  await safeGuard.observe("frame");
  const aimed = await safeGuard.aim({
    ...at(670, 470, "Person 1"),
    cell: 88,
  });
  assert.deepEqual(pixels(aimed), { x: 670, y: 470 });

  // Named control exists elsewhere -> still throws.
  const other = control(18, "button", "Person 1", 100, 100, 80, 40);
  const elsewhereGuard = makeGuard([safeBtn, other]);
  await elsewhereGuard.observe("frame");
  await assert.rejects(
    elsewhereGuard.aim({ ...at(670, 470, "Person 1"), cell: 88 }),
    /not at this position/,
  );

  // Costly control ("Delete") -> still throws.
  const costlyGuard = makeGuard([delBtn]);
  await costlyGuard.observe("frame");
  await assert.rejects(
    costlyGuard.aim({ ...at(670, 470, "Person 1"), cell: 88 }),
    /not at this position/,
  );
});

test("Guard.aim falls back to local OCR when UIA finds no matching control", async () => {
  const guard = new Guard({
    bounds: () => ({ x: 0, y: 0, width: 1536, height: 864 }),
    access: new Access(
      {
        snapshot: () => ({ window: "wa", controls: [] }),
        press: () => false,
        matches: () => true,
      },
      120,
    ),
    read: async () => "frame",
    readText: async () => ({
      width: 1440,
      height: 810,
      words: [
        {
          text: "Type",
          confidence: 0.96,
          flags: 0,
          rect: { left: 520, top: 728, right: 560, bottom: 748 },
        },
        {
          text: "a",
          confidence: 0.96,
          flags: 0,
          rect: { left: 566, top: 728, right: 576, bottom: 748 },
        },
        {
          text: "message",
          confidence: 0.96,
          flags: 2,
          rect: { left: 582, top: 728, right: 650, bottom: 748 },
        },
      ],
    }),
    patchMatches: () => true,
    approve: async () => true,
    showLabel: () => {},
    delay: async () => {},
  });
  await guard.observe("frame");
  // Model aimed slightly below onto the taskbar (y=938 -> 810 DIP), OCR snaps up to "Type a message" (y=911).
  const aimed = await guard.aim({
    action: "click",
    x: 375,
    y: 938,
    target: "Type a message",
  });
  assert.equal(aimed.x, 406);
  assert.equal(aimed.y, 911);
  assert.equal(aimed.ocrVerified, true);
});

test("Guard.aim probes altPoint via OCR when primary point has no match", async () => {
  const probed = [];
  const guard = new Guard({
    bounds: () => ({ x: 0, y: 0, width: 3456, height: 1080 }),
    access: new Access(
      {
        snapshot: () => ({ window: "w1", controls: [] }),
        press: () => false,
        matches: () => true,
      },
      120,
    ),
    read: async () => "frame",
    readText: async (_frame, _signal, pt) => {
      probed.push(pt);
      if (pt.x !== 650) return { width: 2880, height: 900, words: [] };
      return {
        width: 2880,
        height: 900,
        words: [
          {
            text: "Kumar",
            confidence: 0.96,
            flags: 0,
            rect: { left: 1730, top: 215, right: 1790, bottom: 235 },
          },
          {
            text: "Ravi",
            confidence: 0.96,
            flags: 2,
            rect: { left: 1796, top: 215, right: 1840, bottom: 235 },
          },
        ],
      };
    },
    patchMatches: () => true,
    approve: async () => true,
    showLabel: () => {},
    delay: async () => {},
  });
  await guard.observe("frame");
  const aimed = await guard.aim({
    action: "click",
    x: 958,
    y: 33,
    altPoint: { x: 650, y: 250, cell: 244 },
    target: "Kumar Ravi",
  });
  assert.deepEqual(probed, [
    { x: 958, y: 33 },
    { x: 650, y: 250 },
  ]);
  assert.equal(aimed.ocrVerified, true);
  assert.equal(aimed.x, 620);
  assert.equal(aimed.y, 250);
});

test("Guard.aim prefers a local OCR match on altPoint over a faraway global match on the first probe", async () => {
  const guard = new Guard({
    bounds: () => ({ x: 0, y: 0, width: 3456, height: 1080 }),
    access: new Access(
      {
        snapshot: () => ({ window: "w1", controls: [] }),
        press: () => false,
        matches: () => true,
      },
      120,
    ),
    read: async () => "frame",
    readText: async (_frame, _signal, pt) => {
      if (pt.x < 500) {
        // Wrong display: text exists far away at x=50, not near pt (x=250).
        return {
          width: 2880,
          height: 900,
          words: [
            {
              text: "Oggy",
              confidence: 0.96,
              flags: 2,
              rect: { left: 100, top: 800, right: 180, bottom: 820 },
            },
          ],
        };
      }
      // Correct display (Display 2): text is right at the probe point (x=625, y=233).
      return {
        width: 2880,
        height: 900,
        words: [
          {
            text: "Oggy",
            confidence: 0.96,
            flags: 2,
            rect: { left: 1760, top: 200, right: 1840, bottom: 220 },
          },
        ],
      };
    },
    patchMatches: () => true,
    approve: async () => true,
    showLabel: () => {},
    delay: async () => {},
  });
  await guard.observe("frame");
  const aimed = await guard.aim({
    action: "click",
    x: 250,
    y: 283,
    altPoint: { x: 625, y: 233, cell: 243 },
    target: "Oggy",
  });
  assert.equal(aimed.ocrVerified, true);
  assert.equal(aimed.x, 625);
  assert.equal(aimed.y, 233);
});

test("Guard.after confirms OCR-verified and window-activating clicks while keeping retry protection", async () => {
  let active = "win1";
  const guard = new Guard({
    bounds: () => bounds,
    access: new Access(
      {
        snapshot: () => ({ window: active, controls: [] }),
        press: () => false,
        matches: () => true,
      },
      120,
    ),
    read: async () => "same-frame",
    patchMatches: () => true,
    activeWindow: () => active,
    approve: async () => true,
    showLabel: () => {},
    delay: async () => {},
    reviewMode: () => "never",
  });

  // 1) OCR-verified click on unchanged frame -> confirmed, retry still armed.
  guard.observation = { frame: "same-frame", map: [], window: "win1" };
  const ocrStep = {
    action: "click",
    x: 730,
    y: 722,
    target: "Type a message",
    ocrVerified: true,
  };
  await guard.before(ocrStep, async () => {});
  const ocrRes = await guard.after(ocrStep, true, { nextAction: "type" });
  assert.match(ocrRes, /screen changed/);
  assert.equal(guard.unverifiedClick, false);
  assert.ok(guard.retry);

  // 2) Clicking unfocused second-monitor window switches activeWindow -> confirmed.
  guard.reset();
  guard.observation = { frame: "same-frame", map: [], window: "win1" };
  active = "win2";
  const winStep = { action: "click", x: 650, y: 250 };
  const winRes = await guard.after(winStep, false);
  assert.match(winRes, /screen changed/);
  assert.equal(guard.unverifiedClick, false);

  // 3) Unnamed blind click on unchanged frame -> still unverified.
  guard.reset();
  guard.observation = { frame: "same-frame", map: [], window: "win2" };
  const blindStep = { action: "click", x: 500, y: 500 };
  const blindRes = await guard.after(blindStep, false);
  assert.match(blindRes, /No visible change/);
  assert.equal(guard.unverifiedClick, true);
});

test("hands-free recheck skips pixel hover check without target but still catches window changes and reviewed clicks", async () => {
  let win = "w1";
  const guard = new Guard({
    reviewMode: () => "never",
    patchMatches: () => false,
    activeWindow: () => win,
    read: async () => "frame-2",
    bounds: () => bounds,
    access: new Access(
      { snapshot: () => null, matches: () => false, press: () => false },
      120,
    ),
  });
  guard.observation = { frame: "frame-1", map: null, window: "w1" };
  await guard.recheck(
    { target: null, frame: "frame-1", reviewed: false },
    at(200, 250),
    { x: 200, y: 250 },
  );
  await assert.rejects(
    guard.recheck(
      { target: null, frame: "frame-1", reviewed: true },
      at(200, 250),
      { x: 200, y: 250 },
    ),
    (e) => e.changed === true,
  );
  win = "w2";
  await assert.rejects(
    guard.recheck(
      { target: null, frame: "frame-1", reviewed: false },
      at(200, 250),
      { x: 200, y: 250 },
    ),
    (e) => e.changed === true,
  );
});
