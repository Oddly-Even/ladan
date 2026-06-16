/* Ladan operator UI kit — shared shell: icon set, app frame, sidebar, topbar. */
const { useState, useEffect, useRef, createElement } = React;

/* ---- Lucide-style icon set (2px stroke, 24 viewBox) ---- */
const P = (d, extra) => createElement("path", { d, ...(extra || {}) });
function Ico({ name, size = 16, ...rest }) {
  const paths = {
    grid: ["M3 3h7v7H3zM14 3h7v7h-7zM14 14h7v7h-7zM3 14h7v7H3z"],
    key: ["M21 2l-2 2m-7.6 7.6a5 5 0 1 0-7 7 5 5 0 0 0 7-7zm0 0L15 8m0 0l3 3 3-3-3-3"],
    spark: [
      "M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M18.4 5.6l-2.1 2.1M7.7 16.3l-2.1 2.1",
      {},
    ],
    flask: [
      "M9 2h6M10 2v6.3a2 2 0 0 1-.4 1.2L5 16a2 2 0 0 0 1.6 3.2h10.8A2 2 0 0 0 19 16l-4.6-6.5a2 2 0 0 1-.4-1.2V2",
    ],
    database: [
      "M12 3c4.4 0 8 1.3 8 3s-3.6 3-8 3-8-1.3-8-3 3.6-3 8-3z",
      "M4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6",
      "M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3",
    ],
    command: ["M9 6a3 3 0 1 0-3 3h12a3 3 0 1 0-3-3v12a3 3 0 1 0 3-3H6a3 3 0 1 0 3 3z"],
    search: ["M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14z", "M21 21l-4.3-4.3"],
    plus: ["M12 5v14M5 12h14"],
    chevDown: ["M6 9l6 6 6-6"],
    chevRight: ["M9 6l6 6-6 6"],
    x: ["M18 6 6 18M6 6l12 12"],
    check: ["M20 6 9 17l-5-5", { strokeWidth: 3 }],
    filter: ["M3 5h18l-7 8v6l-4-2v-4z"],
    copy: ["M9 9h11v11H9z", "M5 15V5a2 2 0 0 1 2-2h10"],
    warn: [
      "M10.3 3.8 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.8a2 2 0 0 0-3.4 0Z",
      "M12 9v4M12 17h.01",
    ],
    shield: ["M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"],
    pencil: ["M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"],
    arrowRight: ["M5 12h14M13 6l6 6-6 6"],
    arrowLeft: ["M19 12H5M11 18l-6-6 6-6"],
    sun: [
      "M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M18.4 5.6 17 7M7 17l-1.4 1.4",
      "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z",
    ],
    moon: ["M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"],
    dots: ["M5 12h.01M12 12h.01M19 12h.01", { strokeWidth: 2.5 }],
    plug: ["M9 2v6M15 2v6M7 8h10v3a5 5 0 0 1-10 0z", "M12 16v6"],
    book: [
      "M4 19.5A2.5 2.5 0 0 1 6.5 17H20",
      "M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z",
    ],
    trash: [
      "M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6",
    ],
    tag: ["M2 12 12 2h8v8L10 20z", "M16 8h.01"],
    pause: ["M6 4h4v16H6zM14 4h4v16h-4z"],
    refresh: ["M21 12a9 9 0 1 1-3-6.7L21 8", "M21 3v5h-5"],
    list: ["M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"],
    target: [
      "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z",
      "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z",
      "M12 12h.01",
    ],
  };
  const d = paths[name] || [];
  return createElement(
    "svg",
    {
      viewBox: "0 0 24 24",
      width: size,
      height: size,
      fill: "none",
      stroke: "currentColor",
      strokeWidth: 2,
      strokeLinecap: "round",
      strokeLinejoin: "round",
      ...rest,
    },
    d.map((seg, i) =>
      Array.isArray(seg) ? P(seg[0], { key: i, ...(seg[1] || {}) }) : P(seg, { key: i }),
    ),
  );
}

const BarnMark = ({ size = 19 }) =>
  createElement(
    "svg",
    { viewBox: "0 0 100 105", width: size, height: (size * 105) / 100, fill: "none" },
    createElement(
      "defs",
      null,
      createElement(
        "mask",
        { id: "barnDoorKit" },
        createElement("rect", { width: 100, height: 105, fill: "#fff" }),
        createElement("rect", { x: 28, y: 56, width: 44, height: 44, fill: "#000" }),
        createElement("rect", { x: 49.2, y: 56, width: 1.6, height: 44, fill: "#fff" }),
      ),
    ),
    createElement("path", {
      d: "M50 4 L96 38 L96 101 L4 101 L4 38 Z",
      fill: "currentColor",
      mask: "url(#barnDoorKit)",
    }),
  );

const NAV = [
  { id: "oversikt", label: "Översikt", icon: "grid" },
  { id: "atkomst", label: "Åtkomst", icon: "key" },
  { id: "insikter", label: "Insikter", icon: "spark", group: "Kunskap" },
  { id: "utvardering", label: "Utvärdering", icon: "flask" },
  { id: "oppnadata", label: "Öppna data", icon: "database" },
  { id: "prompts", label: "Prompts", icon: "command" },
];

function Sidebar({ view, onNav }) {
  let lastGroup = null;
  return createElement(
    "div",
    { className: "side" },
    createElement(
      "div",
      { className: "side__brand" },
      createElement("span", { className: "m" }, createElement(BarnMark, null)),
      "Ladan",
    ),
    createElement(
      "div",
      { className: "navgrp" },
      NAV.map((n) => {
        const items = [];
        if (n.group && n.group !== lastGroup) {
          lastGroup = n.group;
          items.push(createElement("div", { className: "navgrp__t", key: n.id + "-g" }, n.group));
        }
        items.push(
          createElement(
            "div",
            {
              key: n.id,
              className: "navitem" + (view === n.id ? " is-active" : ""),
              onClick: () => onNav(n.id),
            },
            createElement(Ico, { name: n.icon }),
            n.label,
          ),
        );
        return items;
      }),
    ),
    createElement(
      "div",
      { className: "side__user" },
      createElement("span", { className: "avatar" }, "AS"),
      createElement(
        "div",
        { className: "nm" },
        createElement("b", null, "Anna Sköld"),
        createElement("span", null, "Administratör"),
      ),
    ),
  );
}

function Topbar({ crumb, theme, onTheme }) {
  return createElement(
    "div",
    { className: "topbar" },
    createElement("span", { className: "topbar__crumb" }, crumb),
    createElement("span", { className: "topbar__sp" }),
    createElement(
      "button",
      { className: "pillbtn" },
      createElement(Ico, { name: "search", size: 14 }),
      "Sök",
      createElement("kbd", null, "⌘K"),
    ),
    createElement(
      "button",
      { className: "pillbtn pillbtn--dark" },
      createElement(Ico, { name: "spark", size: 14 }),
      "Assistent",
      createElement("kbd", null, "A"),
    ),
    createElement(
      "button",
      { className: "iconbtn", onClick: onTheme, "aria-label": "Växla tema" },
      createElement(Ico, { name: theme === "dark" ? "sun" : "moon", size: 15 }),
    ),
  );
}

/* AppShell — browser frame + sidebar + topbar + content slot */
function AppShell({ view, onNav, crumb, theme, onTheme, children, modal }) {
  return createElement(
    "div",
    { className: "frame" },
    createElement(
      "div",
      { className: "frame__bar" },
      createElement(
        "div",
        { className: "frame__dots" },
        createElement("i"),
        createElement("i"),
        createElement("i"),
      ),
      createElement("div", { className: "frame__url" }, "ladan.kommun.se/console"),
    ),
    createElement(
      "div",
      { className: "app" },
      createElement(Sidebar, { view, onNav }),
      createElement(
        "div",
        { className: "main" },
        createElement(Topbar, { crumb, theme, onTheme }),
        createElement("div", { className: "content" }, children),
      ),
      modal,
    ),
  );
}

Object.assign(window, { Ico, BarnMark, Sidebar, Topbar, AppShell, NAV });
