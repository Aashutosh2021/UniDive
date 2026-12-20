const test = require("node:test");
const assert = require("node:assert/strict");
const {
  buildGrid,
  resolveCell,
  cellAt,
  gridNote,
} = require("../app/screen-grid");
const { validate } = require("../app/commands");

const display1 = { id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 } };
const display2 = { id: 2, bounds: { x: 1920, y: 0, width: 1536, height: 864 } };

test("buildGrid on one display produces 192 cells spanning 0..1000 and null when empty", () => {
  assert.equal(buildGrid([]), null);
  assert.equal(buildGrid(), null);

  const grid = buildGrid([display1]);
  assert.equal(grid.cols, 16);
  assert.equal(grid.rows, 12);
  assert.equal(grid.displays.length, 1);
  assert.equal(grid.cells.length, 192);
  assert.equal(grid.displays[0].startCell, 1);
  assert.equal(grid.displays[0].endCell, 192);
  assert.deepEqual(grid.displays[0].norm, {
    left: 0,
    top: 0,
    width: 1000,
    height: 1000,
  });
  assert.equal(grid.cells[0].id, 1);
  assert.equal(grid.cells[0].left, 0);
  assert.equal(grid.cells[0].top, 0);
  assert.equal(grid.cells[191].id, 192);
  assert.equal(Math.round(grid.cells[191].left + grid.cells[191].width), 1000);
  assert.equal(Math.round(grid.cells[191].top + grid.cells[191].height), 1000);
});

test("buildGrid on two mixed-size displays assigns 1..192 and 193..384 in union 0..1000 space", () => {
  const grid = buildGrid([display1, display2]);
  assert.equal(grid.displays.length, 2);
  assert.equal(grid.cells.length, 384);
  assert.deepEqual(grid.bounds, { x: 0, y: 0, width: 3456, height: 1080 });

  assert.equal(grid.displays[0].startCell, 1);
  assert.equal(grid.displays[0].endCell, 192);
  assert.equal(grid.displays[1].startCell, 193);
  assert.equal(grid.displays[1].endCell, 384);

  const d1NormW = (1920 * 1000) / 3456;
  const d2NormW = (1536 * 1000) / 3456;
  const d2NormH = (864 * 1000) / 1080;

  assert.ok(Math.abs(grid.displays[0].norm.left - 0) < 1e-9);
  assert.ok(Math.abs(grid.displays[0].norm.width - d1NormW) < 1e-9);
  assert.ok(Math.abs(grid.displays[0].norm.height - 1000) < 1e-9);

  assert.ok(Math.abs(grid.displays[1].norm.left - d1NormW) < 1e-9);
  assert.ok(Math.abs(grid.displays[1].norm.top - 0) < 1e-9);
  assert.ok(Math.abs(grid.displays[1].norm.width - d2NormW) < 1e-9);
  assert.ok(Math.abs(grid.displays[1].norm.height - d2NormH) < 1e-9);
});

test("buildGrid sorts reversed display input left-to-right", () => {
  const grid = buildGrid([display2, display1]);
  assert.equal(grid.displays.length, 2);
  assert.equal(grid.displays[0].bounds.x, 0);
  assert.equal(grid.displays[0].startCell, 1);
  assert.equal(grid.displays[0].endCell, 192);
  assert.equal(grid.displays[1].bounds.x, 1920);
  assert.equal(grid.displays[1].startCell, 193);
  assert.equal(grid.displays[1].endCell, 384);
});

test("resolveCell resolves center and all edge/corner anchors across displays", () => {
  const grid = buildGrid([display1, display2]);
  const anchors = {
    tl: [0.2, 0.2],
    t: [0.5, 0.2],
    tr: [0.8, 0.2],
    l: [0.2, 0.5],
    c: [0.5, 0.5],
    r: [0.8, 0.5],
    bl: [0.2, 0.8],
    b: [0.5, 0.8],
    br: [0.8, 0.8],
  };

  for (const id of [1, 14, 192, 193, 260, 384]) {
    const cell = grid.cells.find((c) => c.id === id);
    for (const [pos, [fx, fy]] of Object.entries(anchors)) {
      const resolved = resolveCell(grid, id, pos);
      assert.equal(resolved.cell.id, id);
      assert.equal(
        resolved.x,
        Math.max(0, Math.min(1000, Math.round(cell.left + cell.width * fx))),
      );
      assert.equal(
        resolved.y,
        Math.max(0, Math.min(1000, Math.round(cell.top + cell.height * fy))),
      );
    }
  }

  // Unknown pos defaults to center.
  const center = resolveCell(grid, 260, "c");
  const fallback = resolveCell(grid, 260, "unknown");
  assert.deepEqual(fallback, center);

  // Invalid / out-of-range IDs return null.
  assert.equal(resolveCell(grid, 0), null);
  assert.equal(resolveCell(grid, 385), null);
  assert.equal(resolveCell(grid, -5), null);
  assert.equal(resolveCell(grid, 1.5), null);
  assert.equal(resolveCell(grid, "abc"), null);
  assert.equal(resolveCell(null, 1), null);
});

test("gridNote returns empty string for null and includes display colors, ranges, and grid-first instructions", () => {
  assert.equal(gridNote(null, 1), "");
  const grid = buildGrid([display1, display2]);
  const note = gridNote(grid, 1);
  assert.match(note, /16 cols x 12 rows/);
  assert.match(note, /Display 1 \(primary\) \[cyan grid\]: cells 1-192/);
  assert.match(note, /Display 2 \[amber grid\]: cells 193-384/);
  assert.match(note, /Pass BOTH cell=<number>/);
  assert.match(note, /never invent generic labels/);
  assert.match(note, /ALREADY open in the active pane/);
});

test("buildGrid supports explicit cols/rows overrides up to 64x32", () => {
  const custom = buildGrid([display1, display2], { cols: 48, rows: 24 });
  assert.equal(custom.cols, 48);
  assert.equal(custom.rows, 24);
  assert.equal(custom.cells.length, 2304);
  assert.equal(custom.displays[0].endCell, 1152);
  assert.equal(custom.displays[1].startCell, 1153);
});

test("cellAt maps normalized 0..1000 points back to their containing cell", () => {
  const grid = buildGrid([display1, display2]);
  for (const id of [1, 25, 192, 193, 260, 384]) {
    const resolved = resolveCell(grid, id, "c");
    const found = cellAt(grid, resolved.x, resolved.y);
    assert.equal(found?.id, id);
  }
  assert.equal(cellAt(null, 100, 100), null);
  assert.equal(cellAt(grid, NaN, 100), null);
  assert.equal(cellAt(grid, 999, 999), null);
});

test("validate accepts, coerces, and sanitizes cell and pos fields", () => {
  const [click] = validate([
    { action: "click", cell: 62, pos: "tr", target: "Close", effect: "none" },
  ]);
  assert.equal(click.cell, 62);
  assert.equal(click.pos, "tr");
  assert.equal(click.target, "Close");

  const [coerced] = validate([{ action: "click", cell: "14", effect: "none" }]);
  assert.equal(coerced.cell, 14);

  const [move, label] = validate([
    { action: "move", cell: 5, effect: "none" },
    { action: "label", cell: 12, text: "Here", effect: "none" },
  ]);
  assert.equal(move.cell, 5);
  assert.equal(label.cell, 12);

  for (const bad of [0, 9999, "abc"]) {
    assert.throws(
      () => validate([{ action: "click", cell: bad, effect: "none" }]),
      /Invalid grid cell/,
    );
  }

  const [droppedPos] = validate([
    { action: "click", cell: 10, pos: "zz", effect: "none" },
  ]);
  assert.equal(droppedPos.cell, 10);
  assert.equal("pos" in droppedPos, false);
});
