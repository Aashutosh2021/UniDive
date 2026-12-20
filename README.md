# UniDive

UniDive is a dual-screen, grid-guided voice and desktop assistant for Windows and macOS.

## Highlights

- **Dual-Screen Capture & Mixed-DPI Targeting:** Captures and coordinates across two displays with accurate scaling on mixed-DPI setups.
- **Numbered Grid Targeting:** Overlays numbered cells for reliable grounding — `1–48` on Display 1 and `49–96` on Display 2 — with `cell` + `pos` anchor points (`tl`, `t`, `tr`, `l`, `c`, `r`, `bl`, `b`, `br`).
- **Clean Raw Frames:** Unannotated raw frames are kept separate from grid-annotated frames so UIA lookups and post-action patch verification remain unaffected.

## Quick Start

```bash
npm install
npm start
npm test
```

## License & Attribution

Released under the [MIT License](LICENSE). Built using OpenSky / Jiwa as a reference base.
