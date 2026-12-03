# 6. Dashboard charts: own small SVG marks, no chart library

- Date: 2026-12-03
- Issue: #36

## Context
The spec named Lit with uPlot for the dashboard and left open whether
ECharts would be better, because NiceGUI and Streamlit draw ECharts
natively. The dashboard design ([docs/design/dashboard.md](../design/dashboard.md))
needs only four forms:
- stat tiles with sparklines;
- line charts with an area wash and a comparison line;
- ranked bar tables;
- one segmented bar.

It also needs things no chart library gives out of the box:
- keyboard navigation of a line chart, with a live region;
- an accessible table for every chart;
- hidden values drawn as gaps with a hatch;
- theming through CSS variables that switch with the host's colour scheme.

The data is small: at most about 760 daily points per series and two
series.

## Decision
- **No chart library.** The dashboard draws its marks itself as SVG in Lit
  templates:
  - a line and area path;
  - axes and gridlines;
  - a crosshair;
  - sparklines;
  - one segmented bar.
- **Bar charts are HTML tables.** A ranked breakdown is a `<table>` whose
  value cell holds a bar. Screen readers, sorting, copy and paste and
  narrow layouts then work as for any table.
- **Colours come from CSS custom properties** (`--zw-*`), so SVG strokes and
  fills follow the host's theme without redrawing.
- **The Python dashboards** use their framework's native charts (ECharts in
  NiceGUI, Streamlit's charts). They follow the same design rules and
  colour defaults, not the same code.

## Alternatives considered
- **uPlot:**
  - For: about 20 kB gzip and very fast.
  - Against: it draws on canvas, so CSS variables do not reach it; every
    theme change needs a redraw with resolved colours. It has no keyboard
    or screen-reader support, and the dashboard would still need its own
    tables, hatches and keyboard layer.
- **ECharts:**
  - For: it matches NiceGUI and has ARIA descriptions.
  - Against: even tree-shaken to a line and a bar chart with the SVG
    renderer it stays well above the dashboard's whole 60 kB budget. Its
    accessibility is a generated description, not keyboard navigation.
- **Chart.js, Recharts, Visx:** too large, canvas-based or tied to React.
  The dashboard is a framework-free web component.
- **d3-scale and d3-shape:** small modules that would give scales, nice
  ticks and path generators. Not chosen up front: what the dashboard needs
  is a linear scale, a day axis and one path generator. If the
  implementation finds tick formatting or time axes costly to get right,
  these two modules may be bundled into the dashboard. They would be
  build-time dependencies of the bundle, not runtime dependencies of any
  package, and this decision allows that.

## Consequences
- The bundle stays under 60 kB gzip with Lit, charts, two locales and
  styles.
- Zählwerk owns its chart code, probably 600 to 1,000 lines once date
  ticks, locales and the keyboard layer are included. Its tests cover
  path geometry, gaps for hidden values and keyboard movement.
- Chart features beyond the four forms (zoom, brushing, maps) are not
  offered. The design does not need them, and adding one means
  revisiting this decision.
- The open question "uPlot or ECharts?" in the spec is decided: neither.
