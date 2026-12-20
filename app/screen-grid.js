const { desktopBounds } = require("./display-source");

const DEFAULT_COLS = 16;
const DEFAULT_ROWS = 12;
const POS_FACTORS = {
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

// Build numbered per-display grids sorted left-to-right inside the stitched 0..1000 union space.
// Leftmost display gets cells 1..192, next display gets 193..384, etc.
function buildGrid(
  displays = [],
  { cols = DEFAULT_COLS, rows = DEFAULT_ROWS } = {},
) {
  const valid = (Array.isArray(displays) ? displays : [])
    .filter((d) => d?.bounds && d.bounds.width > 0 && d.bounds.height > 0)
    .sort((a, b) => a.bounds.x - b.bounds.x || a.bounds.y - b.bounds.y);
  if (!valid.length) return null;
  const union = desktopBounds(valid);
  if (!union || union.width <= 0 || union.height <= 0) return null;
  const safeCols = Math.max(1, Math.min(64, Math.round(cols)));
  const safeRows = Math.max(1, Math.min(32, Math.round(rows)));
  const regions = [];
  const cells = [];
  let nextId = 1;
  for (let index = 0; index < valid.length; index++) {
    const d = valid[index];
    const b = d.bounds;
    const norm = {
      left: ((b.x - union.x) * 1000) / union.width,
      top: ((b.y - union.y) * 1000) / union.height,
      width: (b.width * 1000) / union.width,
      height: (b.height * 1000) / union.height,
    };
    const startCell = nextId;
    const cellW = norm.width / safeCols;
    const cellH = norm.height / safeRows;
    const dipW = b.width / safeCols;
    const dipH = b.height / safeRows;
    for (let row = 0; row < safeRows; row++) {
      for (let col = 0; col < safeCols; col++) {
        cells.push({
          id: nextId++,
          displayIndex: index,
          row,
          col,
          left: norm.left + col * cellW,
          top: norm.top + row * cellH,
          width: cellW,
          height: cellH,
          bounds: {
            x: b.x + col * dipW,
            y: b.y + row * dipH,
            width: dipW,
            height: dipH,
          },
        });
      }
    }
    regions.push({
      index,
      id: d.id,
      startCell,
      endCell: nextId - 1,
      cols: safeCols,
      rows: safeRows,
      bounds: b,
      norm,
    });
  }
  return {
    bounds: union,
    cols: safeCols,
    rows: safeRows,
    displays: regions,
    cells,
  };
}

function resolveCell(grid, cellId, pos = "c") {
  const id = Number(cellId);
  if (!grid?.cells?.length || !Number.isInteger(id)) return null;
  const cell = grid.cells.find((c) => c.id === id);
  if (!cell) return null;
  const [fx, fy] = POS_FACTORS[pos] || POS_FACTORS.c;
  const x = Math.max(
    0,
    Math.min(1000, Math.round(cell.left + cell.width * fx)),
  );
  const y = Math.max(
    0,
    Math.min(1000, Math.round(cell.top + cell.height * fy)),
  );
  return { x, y, cell };
}

function cellAt(grid, x, y) {
  if (!grid?.cells?.length || !Number.isFinite(x) || !Number.isFinite(y))
    return null;
  const eps = 1e-6;
  return (
    grid.cells.find(
      (c) =>
        x >= c.left - eps &&
        x <= c.left + c.width + eps &&
        y >= c.top - eps &&
        y <= c.top + c.height + eps,
    ) || null
  );
}

const GRID_COLOR_NAMES = ["cyan", "amber", "emerald", "violet"];

function gridNote(grid, primaryId) {
  if (!grid?.displays?.length) return "";
  const ranges = grid.displays.map((d) => {
    const color = GRID_COLOR_NAMES[d.index % GRID_COLOR_NAMES.length];
    const role = d.id === primaryId ? " (primary)" : "";
    return `Display ${d.index + 1}${role} [${color} grid]: cells ${d.startCell}-${d.endCell}`;
  });
  return `Numbered grid overlay is drawn left-to-right on screenshots (${grid.cols} cols x ${grid.rows} rows per display; ${ranges.join("; ")}). Each 1-3 digit badge sits in the TOP-LEFT corner of its OWN cell. For EVERY click on a visible element: (1) First check WHICH monitor contains the target window/element and pick ONLY from that display's cell range (e.g. Display 1 cyan vs Display 2 amber). (2) Pass BOTH cell=<number> (plus optional pos=<c|tl|t|tr|l|r|bl|b|br>) AND x, y (0-1000 normalized center of the element) so UniDive cross-checks both points. (3) Always set target to the exact short visible text on the element (e.g. "Kumar Ravi 2", "Type a message", "Search", "Aashutosh" — never invent generic labels like "Person 1" when real text is visible). If a chat, tab, or conversation is ALREADY open in the active pane, do NOT click its sidebar row again — click the target control inside the open pane (e.g. "Type a message") directly.`;
}

module.exports = {
  buildGrid,
  resolveCell,
  cellAt,
  gridNote,
  DEFAULT_COLS,
  DEFAULT_ROWS,
};
