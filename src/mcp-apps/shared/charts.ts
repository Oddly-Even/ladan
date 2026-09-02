/**
 * Shared SVG chart module for MCP App views — bar / line / pie / scatter,
 * multi-series, legend, axis labels. Pure DOM construction via
 * `createElementNS` (no chart library, no browser globals at module load), so
 * it is jsdom-testable and safe to inline in the app bundles.
 *
 * Theming: chrome (text, axes, gridlines) inherits the host text color via
 * `currentColor` at reduced opacity, so it adapts to the host theme like the
 * rest of the app CSS. Series marks need DISTINGUISHABLE hues, which the
 * MCP Apps style variables don't provide (the spec defines text/background/
 * border colors, no categorical data palette) — so series colors come from a
 * fixed 8-hue cycle at medium lightness, chosen to read on both light and
 * dark host surfaces.
 */

export type ChartType = "bar" | "line" | "pie" | "scatter";

export type ChartSeries = {
  name?: string;
  values: Array<number | null>;
};

export type ChartSpec = {
  type: ChartType;
  title?: string;
  xLabel?: string;
  yLabel?: string;
  /** Category labels (x positions). For scatter, numeric labels become x values. */
  labels: string[];
  series: ChartSeries[];
  /** Bar only: stack series instead of grouping them. */
  stacked?: boolean;
};

export type ChartOptions = {
  /** viewBox width/height — the SVG itself scales to its container. */
  width?: number;
  height?: number;
  /** BCP-47 locale for tick number formatting. */
  locale?: string;
};

/** Medium-lightness hue cycle that reads on light and dark host surfaces. */
const PALETTE = [
  "hsl(215 65% 52%)",
  "hsl(30 80% 48%)",
  "hsl(145 55% 40%)",
  "hsl(355 65% 54%)",
  "hsl(275 50% 56%)",
  "hsl(190 65% 40%)",
  "hsl(50 70% 44%)",
  "hsl(0 0% 55%)",
];

export function seriesColor(i: number): string {
  return PALETTE[i % PALETTE.length]!;
}

const SVG_NS = "http://www.w3.org/2000/svg";

const MUTED = "color-mix(in srgb, currentColor 55%, transparent)";
const FAINT = "color-mix(in srgb, currentColor 18%, transparent)";

type Frame = { left: number; top: number; width: number; height: number };

function el<K extends string>(
  doc: Document,
  name: K,
  attrs: Record<string, string | number> = {},
  text?: string,
): SVGElement {
  const node = doc.createElementNS(SVG_NS, name) as SVGElement;
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  if (text !== undefined) node.textContent = text;
  return node;
}

function truncateLabel(s: string, max = 14): string {
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/** ~`count` rounded tick values spanning [min, max] (inclusive extremes). */
export function niceTicks(min: number, max: number, count = 5): number[] {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return [0];
  if (min === max) {
    const pad = Math.abs(min) || 1;
    min -= pad / 2;
    max += pad / 2;
  }
  const span = max - min;
  const rawStep = span / Math.max(1, count);
  const mag = 10 ** Math.floor(Math.log10(rawStep));
  const norm = rawStep / mag;
  const step = (norm >= 5 ? 5 : norm >= 2 ? 2 : 1) * mag;
  const start = Math.ceil(min / step) * step;
  const ticks: number[] = [];
  for (let v = start; v <= max + step / 1e6; v += step) {
    // Snap floating-point drift (0.30000000000000004 → 0.3).
    ticks.push(Number(v.toPrecision(12)));
  }
  return ticks.length > 0 ? ticks : [min, max];
}

function extent(spec: ChartSpec): { min: number; max: number } {
  let min = Infinity;
  let max = -Infinity;
  if (spec.type === "bar" && spec.stacked) {
    for (let i = 0; i < spec.labels.length; i++) {
      let pos = 0;
      let neg = 0;
      for (const s of spec.series) {
        const v = s.values[i];
        if (v === null || v === undefined || !Number.isFinite(v)) continue;
        if (v >= 0) pos += v;
        else neg += v;
      }
      min = Math.min(min, neg);
      max = Math.max(max, pos);
    }
  } else {
    for (const s of spec.series) {
      for (const v of s.values) {
        if (v === null || v === undefined || !Number.isFinite(v)) continue;
        min = Math.min(min, v);
        max = Math.max(max, v);
      }
    }
  }
  if (min === Infinity) return { min: 0, max: 1 };
  // Bars are anchored at zero.
  if (spec.type === "bar") {
    min = Math.min(min, 0);
    max = Math.max(max, 0);
  }
  if (min === max) {
    const pad = Math.abs(min) || 1;
    return { min: min - pad / 2, max: max + pad / 2 };
  }
  return { min, max };
}

/** Numeric x readings for scatter: numeric labels, else the label index. */
function scatterXs(labels: string[]): number[] {
  const parsed = labels.map((l) => Number(l));
  return parsed.every((n) => Number.isFinite(n)) ? parsed : labels.map((_, i) => i);
}

function legend(
  doc: Document,
  spec: ChartSpec,
  frame: { left: number; width: number },
  y: number,
  colorOf: (i: number) => string,
  names: string[],
): SVGElement {
  const g = el(doc, "g", { class: "chart__legend" });
  let x = frame.left;
  names.forEach((name, i) => {
    const item = el(doc, "g", { class: "chart__legend-item" });
    item.appendChild(
      el(doc, "rect", { x, y: y - 8, width: 10, height: 10, rx: 2, fill: colorOf(i) }),
    );
    item.appendChild(
      el(doc, "text", { x: x + 14, y, class: "chart__legend-label", fill: "currentColor" }, name),
    );
    g.appendChild(item);
    // Approximate advance — SVG has no reflow in jsdom; 7px/char works for
    // the small legend type size.
    x += 14 + name.length * 7 + 18;
  });
  return g;
}

function axes(
  doc: Document,
  spec: ChartSpec,
  frame: Frame,
  ticks: number[],
  yOf: (v: number) => number,
  fmt: Intl.NumberFormat,
): SVGElement {
  const g = el(doc, "g", { class: "chart__axes" });
  for (const t of ticks) {
    const y = yOf(t);
    g.appendChild(
      el(doc, "line", {
        x1: frame.left,
        x2: frame.left + frame.width,
        y1: y,
        y2: y,
        stroke: FAINT,
        "stroke-width": 1,
        class: "chart__gridline",
      }),
    );
    g.appendChild(
      el(
        doc,
        "text",
        {
          x: frame.left - 8,
          y: y + 3,
          "text-anchor": "end",
          class: "chart__tick",
          fill: MUTED,
        },
        fmt.format(t),
      ),
    );
  }
  return g;
}

function xCategoryLabels(
  doc: Document,
  labels: string[],
  frame: Frame,
  xCenterOf: (i: number) => number,
): SVGElement {
  const g = el(doc, "g", { class: "chart__xlabels" });
  const maxShown = Math.max(1, Math.floor(frame.width / 70));
  const every = Math.ceil(labels.length / maxShown);
  labels.forEach((label, i) => {
    if (i % every !== 0) return;
    g.appendChild(
      el(
        doc,
        "text",
        {
          x: xCenterOf(i),
          y: frame.top + frame.height + 16,
          "text-anchor": "middle",
          class: "chart__tick",
          fill: MUTED,
        },
        truncateLabel(label),
      ),
    );
  });
  return g;
}

function frameFor(spec: ChartSpec, width: number, height: number, legendRows: number): Frame {
  const top = (spec.title ? 26 : 8) + legendRows * 18;
  const bottom = 24 + (spec.xLabel ? 18 : 0);
  const left = 56 + (spec.yLabel ? 18 : 0);
  return { left, top, width: width - left - 12, height: height - top - bottom };
}

function chartShell(
  doc: Document,
  spec: ChartSpec,
  width: number,
  height: number,
): { svg: SVGElement; frame: Frame; names: string[]; hasLegend: boolean } {
  const svg = el(doc, "svg", {
    viewBox: `0 0 ${width} ${height}`,
    class: "chart",
    role: "img",
    ...(spec.title ? { "aria-label": spec.title } : {}),
  });
  const names =
    spec.type === "pie" ? spec.labels : spec.series.map((s, i) => s.name ?? `Serie ${i + 1}`);
  const hasLegend = spec.type === "pie" || spec.series.length > 1;
  const frame = frameFor(spec, width, height, hasLegend ? 1 : 0);
  if (spec.title) {
    svg.appendChild(
      el(
        doc,
        "text",
        {
          x: width / 2,
          y: 16,
          "text-anchor": "middle",
          class: "chart__title",
          fill: "currentColor",
        },
        spec.title,
      ),
    );
  }
  if (spec.xLabel) {
    svg.appendChild(
      el(
        doc,
        "text",
        {
          x: frame.left + frame.width / 2,
          y: height - 6,
          "text-anchor": "middle",
          class: "chart__axis-label",
          fill: MUTED,
        },
        spec.xLabel,
      ),
    );
  }
  if (spec.yLabel) {
    const y = frame.top + frame.height / 2;
    svg.appendChild(
      el(
        doc,
        "text",
        {
          x: 14,
          y,
          "text-anchor": "middle",
          transform: `rotate(-90 14 ${y})`,
          class: "chart__axis-label",
          fill: MUTED,
        },
        spec.yLabel,
      ),
    );
  }
  return { svg, frame, names, hasLegend };
}

function renderXY(doc: Document, spec: ChartSpec, opts: Required<ChartOptions>): SVGElement {
  const { svg, frame, names, hasLegend } = chartShell(doc, spec, opts.width, opts.height);
  const fmt = new Intl.NumberFormat(opts.locale, { maximumFractionDigits: 2 });
  const { min, max } = extent(spec);
  const ticks = niceTicks(min, max);
  const lo = Math.min(min, ticks[0] ?? min);
  const hi = Math.max(max, ticks[ticks.length - 1] ?? max);
  const yOf = (v: number) => frame.top + frame.height - ((v - lo) / (hi - lo)) * frame.height;

  if (hasLegend) {
    svg.appendChild(legend(doc, spec, frame, frame.top - 8, seriesColor, names));
  }
  svg.appendChild(axes(doc, spec, frame, ticks, yOf, fmt));

  const n = spec.labels.length;
  const slot = frame.width / Math.max(1, n);
  const xCenterOf = (i: number) => frame.left + slot * i + slot / 2;

  if (spec.type === "bar") {
    const groups = el(doc, "g", { class: "chart__bars" });
    const zeroY = yOf(Math.max(lo, Math.min(hi, 0)));
    if (spec.stacked) {
      for (let i = 0; i < n; i++) {
        let posBase = 0;
        let negBase = 0;
        const w = Math.min(slot * 0.6, 48);
        spec.series.forEach((s, si) => {
          const v = s.values[i];
          if (v === null || v === undefined || !Number.isFinite(v) || v === 0) return;
          const base = v > 0 ? posBase : negBase;
          const y0 = yOf(base);
          const y1 = yOf(base + v);
          groups.appendChild(
            el(doc, "rect", {
              x: xCenterOf(i) - w / 2,
              y: Math.min(y0, y1),
              width: w,
              height: Math.abs(y1 - y0),
              fill: seriesColor(si),
              class: "chart__bar",
              "data-series": si,
              "data-index": i,
            }),
          );
          if (v > 0) posBase += v;
          else negBase += v;
        });
      }
    } else {
      const groupW = Math.min(slot * 0.7, 48 * spec.series.length);
      const barW = groupW / spec.series.length;
      for (let i = 0; i < n; i++) {
        spec.series.forEach((s, si) => {
          const v = s.values[i];
          if (v === null || v === undefined || !Number.isFinite(v)) return;
          const y = yOf(v);
          groups.appendChild(
            el(doc, "rect", {
              x: xCenterOf(i) - groupW / 2 + si * barW,
              y: Math.min(y, zeroY),
              width: Math.max(1, barW - 2),
              height: Math.max(1, Math.abs(zeroY - y)),
              fill: seriesColor(si),
              class: "chart__bar",
              "data-series": si,
              "data-index": i,
            }),
          );
        });
      }
    }
    svg.appendChild(groups);
  } else if (spec.type === "line") {
    spec.series.forEach((s, si) => {
      const points = s.values
        .map((v, i) =>
          v === null || v === undefined || !Number.isFinite(v) ? null : `${xCenterOf(i)},${yOf(v)}`,
        )
        .filter((p): p is string => p !== null);
      svg.appendChild(
        el(doc, "polyline", {
          points: points.join(" "),
          fill: "none",
          stroke: seriesColor(si),
          "stroke-width": 2,
          class: "chart__line",
          "data-series": si,
        }),
      );
      if (s.values.length <= 30) {
        s.values.forEach((v, i) => {
          if (v === null || v === undefined || !Number.isFinite(v)) return;
          svg.appendChild(
            el(doc, "circle", {
              cx: xCenterOf(i),
              cy: yOf(v),
              r: 3,
              fill: seriesColor(si),
              class: "chart__point",
              "data-series": si,
              "data-index": i,
            }),
          );
        });
      }
    });
  } else {
    // scatter
    const xs = scatterXs(spec.labels);
    const xMin = Math.min(...xs);
    const xMax = Math.max(...xs);
    const xSpan = xMax - xMin || 1;
    const xOf = (x: number) => frame.left + ((x - xMin) / xSpan) * frame.width;
    spec.series.forEach((s, si) => {
      s.values.forEach((v, i) => {
        if (v === null || v === undefined || !Number.isFinite(v)) return;
        svg.appendChild(
          el(doc, "circle", {
            cx: xOf(xs[i]!),
            cy: yOf(v),
            r: 4,
            fill: seriesColor(si),
            "fill-opacity": 0.85,
            class: "chart__point",
            "data-series": si,
            "data-index": i,
          }),
        );
      });
    });
  }

  if (spec.type !== "scatter") {
    svg.appendChild(xCategoryLabels(doc, spec.labels, frame, xCenterOf));
  } else {
    // Scatter gets numeric x ticks instead of category labels.
    const xs = scatterXs(spec.labels);
    const xTicks = niceTicks(Math.min(...xs), Math.max(...xs));
    const xMin = Math.min(...xs);
    const xSpan = Math.max(...xs) - xMin || 1;
    const g = el(doc, "g", { class: "chart__xlabels" });
    for (const t of xTicks) {
      g.appendChild(
        el(
          doc,
          "text",
          {
            x: frame.left + ((t - xMin) / xSpan) * frame.width,
            y: frame.top + frame.height + 16,
            "text-anchor": "middle",
            class: "chart__tick",
            fill: MUTED,
          },
          fmt.format(t),
        ),
      );
    }
    svg.appendChild(g);
  }

  return svg;
}

function renderPie(doc: Document, spec: ChartSpec, opts: Required<ChartOptions>): SVGElement {
  const { svg, frame, names } = chartShell(doc, spec, opts.width, opts.height);
  const fmt = new Intl.NumberFormat(opts.locale, { maximumFractionDigits: 1 });
  const values = (spec.series[0]?.values ?? []).map((v) =>
    v === null || v === undefined || !Number.isFinite(v) || v < 0 ? 0 : v,
  );
  const total = values.reduce((a, b) => a + b, 0);
  const cx = frame.left + frame.width / 2;
  const cy = frame.top + frame.height / 2;
  const r = Math.min(frame.width, frame.height) / 2 - 4;

  svg.appendChild(legend(doc, spec, frame, frame.top - 8, seriesColor, names));

  if (total <= 0 || r <= 0) return svg;

  // A single non-zero slice is a full circle (an arc with equal endpoints
  // renders nothing).
  const nonZero = values.filter((v) => v > 0);
  if (nonZero.length === 1) {
    const si = values.findIndex((v) => v > 0);
    svg.appendChild(
      el(doc, "circle", {
        cx,
        cy,
        r,
        fill: seriesColor(si),
        class: "chart__slice",
        "data-index": si,
      }),
    );
    return svg;
  }

  let angle = -Math.PI / 2;
  values.forEach((v, i) => {
    if (v <= 0) return;
    const sweep = (v / total) * Math.PI * 2;
    const x0 = cx + r * Math.cos(angle);
    const y0 = cy + r * Math.sin(angle);
    const x1 = cx + r * Math.cos(angle + sweep);
    const y1 = cy + r * Math.sin(angle + sweep);
    const large = sweep > Math.PI ? 1 : 0;
    svg.appendChild(
      el(doc, "path", {
        d: `M ${cx} ${cy} L ${x0} ${y0} A ${r} ${r} 0 ${large} 1 ${x1} ${y1} Z`,
        fill: seriesColor(i),
        class: "chart__slice",
        "data-index": i,
      }),
    );
    // Percentage label on slices wide enough to hold one.
    if (sweep > 0.35) {
      const mid = angle + sweep / 2;
      svg.appendChild(
        el(
          doc,
          "text",
          {
            x: cx + r * 0.62 * Math.cos(mid),
            y: cy + r * 0.62 * Math.sin(mid) + 3,
            "text-anchor": "middle",
            class: "chart__pct",
            fill: "white",
          },
          `${fmt.format((v / total) * 100)}%`,
        ),
      );
    }
    angle += sweep;
  });
  return svg;
}

/**
 * Render a chart spec into a standalone `<svg>` (viewBox-scaled — size it
 * with CSS). The caller appends it to the DOM.
 */
export function renderChart(
  doc: Document,
  spec: ChartSpec,
  options: ChartOptions = {},
): SVGElement {
  const opts: Required<ChartOptions> = {
    width: options.width ?? 640,
    height: options.height ?? 320,
    locale: options.locale ?? "en",
  };
  return spec.type === "pie" ? renderPie(doc, spec, opts) : renderXY(doc, spec, opts);
}
