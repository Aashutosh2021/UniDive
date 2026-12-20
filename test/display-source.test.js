const test = require("node:test");
const assert = require("node:assert/strict");
const {
  desktopBounds,
  clampToDisplays,
  sourceForDisplay,
  primaryScreenSource,
} = require("../app/display-source");

test("desktopBounds computes the union across multiple displays", () => {
  const displays = [
    { id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 } },
    { id: 2, bounds: { x: 1920, y: 0, width: 1536, height: 864 } },
  ];
  assert.deepEqual(desktopBounds(displays), {
    x: 0,
    y: 0,
    width: 3456,
    height: 1080,
  });
  assert.deepEqual(
    desktopBounds([
      { id: 1, bounds: { x: -1536, y: 100, width: 1536, height: 864 } },
      { id: 2, bounds: { x: 0, y: 0, width: 1920, height: 1080 } },
    ]),
    { x: -1536, y: 0, width: 3456, height: 1080 },
  );
  assert.equal(desktopBounds([]), null);
});

test("clampToDisplays keeps points inside real displays and out of L-shaped dead zones", () => {
  const displays = [
    { id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 } },
    { id: 2, bounds: { x: 1920, y: 0, width: 1536, height: 864 } },
  ];
  assert.deepEqual(clampToDisplays(displays, { x: 500, y: 500 }), {
    x: 500,
    y: 500,
  });
  assert.deepEqual(clampToDisplays(displays, { x: 2500, y: 800 }), {
    x: 2500,
    y: 800,
  });
  // Point in the empty gap below the 1536x864 secondary monitor snaps to y=863.
  assert.deepEqual(clampToDisplays(displays, { x: 2500, y: 950 }), {
    x: 2500,
    y: 863,
  });
  // Point close to the primary monitor edge snaps to x=1919.
  assert.deepEqual(clampToDisplays(displays, { x: 1930, y: 1000 }), {
    x: 1919,
    y: 1000,
  });
});

test("sourceForDisplay matches by display_id, then index/name when display_id is empty", () => {
  const displays = [
    { id: 101, bounds: { x: 0, y: 0, width: 1920, height: 1080 } },
    { id: 202, bounds: { x: 1920, y: 0, width: 1536, height: 864 } },
  ];
  const withIds = [
    { id: "screen:0:0", name: "Screen 1", display_id: "202" },
    { id: "screen:1:0", name: "Screen 2", display_id: "101" },
  ];
  assert.equal(sourceForDisplay(withIds, displays, displays[0]), withIds[1]);
  assert.equal(sourceForDisplay(withIds, displays, displays[1]), withIds[0]);
  assert.equal(primaryScreenSource(withIds, displays, displays[0]), withIds[1]);

  // Multi-monitor Windows where Chromium leaves display_id empty.
  const emptyIds = [
    { id: "screen:0:0", name: "Screen 1", display_id: "" },
    { id: "screen:1:0", name: "Screen 2", display_id: "" },
  ];
  assert.equal(sourceForDisplay(emptyIds, displays, displays[0]), emptyIds[0]);
  assert.equal(sourceForDisplay(emptyIds, displays, displays[1]), emptyIds[1]);

  // Fallback by name/id when counts differ.
  const extra = [
    { id: "screen:9:0", name: "Other", display_id: "" },
    { id: "screen:1:0", name: "Screen 2", display_id: "" },
    { id: "screen:2:0", name: "Screen 3", display_id: "" },
  ];
  assert.equal(sourceForDisplay(extra, displays, displays[1]), extra[1]);
  assert.equal(sourceForDisplay([], displays, displays[0]), null);
});
