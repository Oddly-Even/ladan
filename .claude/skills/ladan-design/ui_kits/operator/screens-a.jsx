/* Ladan operator UI kit — Översikt, Åtkomst (list + bulk + wizard) */
const { useState: useStateA } = React;

function Eyelabel({ children }) {
  return <span className="eyelabel">{children}</span>;
}

/* ===================== ÖVERSIKT ===================== */
function Oversikt() {
  return (
    <div className="page">
      <div className="page__top">
        <div className="grow">
          <h1 className="page__title">Översikt</h1>
          <p className="page__lede">
            Status för kunskapstjänsten — datakällor, körningar och åtkomster.
          </p>
        </div>
      </div>

      <div style={{ marginTop: "var(--space-lede-tool)" }} className="alert">
        <span className="alert__ico">
          <Ico name="warn" size={22} />
        </span>
        <b>3 datakällor kräver åtgärd</b>
        <div className="alert__chips">
          <span className="acard">
            Bygglov <b>2</b>
          </span>
          <span className="acard">
            Avfall <b>1</b>
          </span>
        </div>
        <span className="alert__sp" />
        <a className="alert__link">
          Visa alla <Ico name="arrowRight" size={13} />
        </a>
      </div>

      <div className="statgrid" style={{ marginTop: 18 }}>
        <Kpi icon="key" label="Åtkomster" num="7" sub="2 pausade" />
        <Kpi icon="database" label="Datakällor" num="14" unit="st" sub="3 kräver åtgärd" />
        <Kpi icon="book" label="Indexerade sidor" num="9 412" sub="senast 12:40 idag" />
        <Kpi icon="flask" label="Körningar OK" num="0" sub="inga senaste 24 h" empty />
      </div>

      <div
        className="dash2"
        style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 14, marginTop: 14 }}
      >
        <div className="card">
          <div className="card__head">
            <Ico name="spark" size={17} />
            <h3>Senaste 24 h</h3>
            <span className="sp" />
          </div>
          <Metric label="Frågor besvarade" value="1 248" />
          <Metric label="Cacheträff" value="62 %" />
          <Metric label="Snittlatens" value="840 ms" last />
        </div>
        <div className="card">
          <div className="card__head">
            <Ico name="database" size={17} />
            <h3>Systemstatus</h3>
            <span className="sp" />
          </div>
          <StatusRow
            name="Crawl-kö"
            meta="4 jobb i kö"
            tag={
              <span className="tag tag--ok">
                <span className="dot" />
                Aktiv
              </span>
            }
          />
          <StatusRow
            name="Indexering"
            meta="senast 12:40"
            tag={
              <span className="tag tag--ok">
                <span className="dot" />
                OK
              </span>
            }
          />
          <StatusRow
            name="Crawls (24 h)"
            meta="2 misslyckade"
            tag={
              <span className="tag tag--err">
                <span className="dot" />
                Fel
              </span>
            }
            last
          />
        </div>
      </div>
    </div>
  );
}
function Kpi({ icon, label, num, unit, sub, empty }) {
  return (
    <div className={"kpi" + (empty ? " kpi--empty" : "")}>
      <div className="kpi__top">
        <span className="kpi__ico">
          <Ico name={icon} />
        </span>
        <span className="kpi__label">{label}</span>
      </div>
      <div className="kpi__num tnum">
        {num}
        {unit && <span className="unit">{unit}</span>}
      </div>
      <div className="kpi__sub">{sub}</div>
    </div>
  );
}
function Metric({ label, value, last }) {
  return (
    <div className="metricrow" style={last ? { borderBottom: 0 } : null}>
      <span className="ml">{label}</span>
      <span
        style={{
          fontFamily: "var(--font-display)",
          fontWeight: 700,
          fontSize: 22,
          letterSpacing: "-.01em",
        }}
        className="tnum"
      >
        {value}
      </span>
    </div>
  );
}
function StatusRow({ name, meta, tag, last }) {
  return (
    <div className="statusrow" style={last ? { borderBottom: 0 } : null}>
      <div>
        <div className="nm">{name}</div>
        <div className="meta">{meta}</div>
      </div>
      <span className="sp" />
      {tag}
    </div>
  );
}

/* ===================== ÅTKOMST ===================== */
const GRANTS = [
  {
    g: "Bygglov",
    rows: [
      {
        name: "Bygglovsassistenten",
        tok: "mcp_sk_4f…a91c",
        conn: "MCP",
        scopes: ["Bygglov", "Detaljplan"],
        status: "active",
        usage: "2 min sedan",
        cost: "12,40 kr",
      },
      {
        name: "Kontaktcenter-bot",
        tok: "mcp_sk_b2…7d10",
        conn: "REST",
        scopes: ["Bygglov"],
        status: "active",
        usage: "1 h sedan",
        cost: "4,10 kr",
      },
    ],
  },
  {
    g: "Avfall & återvinning",
    rows: [
      {
        name: "Avfallsguiden",
        tok: "mcp_sk_91…ff02",
        conn: "MCP",
        scopes: ["Avfall", "Återvinning", "Tömning"],
        status: "paused",
        usage: "—",
        cost: "0,00 kr",
      },
      {
        name: "Sophämtning-API",
        tok: "mcp_sk_77…1a8e",
        conn: "REST",
        scopes: ["Tömning"],
        status: "active",
        usage: "3 dgar sedan",
        cost: "0,80 kr",
      },
    ],
  },
];
const COLS = "36px minmax(160px,1.6fr) 92px minmax(150px,1.5fr) minmax(120px,1fr) 110px 96px";

function Atkomst({ onNew }) {
  const [sel, setSel] = useStateA({});
  const ids = GRANTS.flatMap((grp) => grp.rows.map((r) => r.name));
  const selCount = Object.values(sel).filter(Boolean).length;
  const toggle = (id) => setSel((s) => ({ ...s, [id]: !s[id] }));

  return (
    <div className="page">
      <div className="page__top">
        <div className="grow">
          <h1 className="page__title">Åtkomst</h1>
          <p className="page__lede">
            API-nycklar och MCP-endpoints som ger klienter åtkomst till kunskapsytor.
          </p>
        </div>
        <div className="split-btn">
          <button className="btn btn--primary" onClick={onNew}>
            <Ico name="plus" size={15} />
            Ny åtkomst
          </button>
          <button className="split-btn__caret">
            <Ico name="chevDown" size={14} />
          </button>
        </div>
      </div>

      <div className="toolbar" style={{ marginTop: "var(--space-lede-tool)" }}>
        <div className="search">
          <Ico name="search" size={15} />
          <input type="search" placeholder="Sök åtkomst eller token…" />
        </div>
        <button className="chipbtn">
          Gruppera <b>Kunskapsyta</b>
        </button>
      </div>
      <div className="filterbar">
        <span className="filterbar__lbl">
          <Ico name="filter" size={14} /> Filter
        </span>
        <button className="chipbtn chipbtn--active">
          Status <b>Aktiv</b>
          <span className="chipbtn__x">
            <Ico name="x" size={12} />
          </span>
        </button>
        <button className="chipbtn">
          Anslutning <Ico name="chevDown" size={14} />
        </button>
        <button className="chipbtn chipbtn--add">+ Fler</button>
        <span className="filter-clear">Rensa</span>
      </div>
      <div className="toolbar__count" style={{ marginTop: 14 }}>
        7 åtkomster · 2 grupper · 1 filter aktivt
      </div>

      <div className="tbl" style={{ marginTop: 14, "--cols": COLS }}>
        <div className="tblgrid tbl__head">
          <div>
            <span className="cbox" />
          </div>
          <div>Namn</div>
          <div>Anslutning</div>
          <div>Kunskapsytor</div>
          <div>Status</div>
          <div className="ar">Senast använd</div>
          <div className="ar">Kostnad</div>
        </div>
        {GRANTS.map((grp) => (
          <React.Fragment key={grp.g}>
            <div className="tbl__group">
              <span className="gname">{grp.g}</span>
              <span className="gcount">{grp.rows.length}</span>
              <span className="gline" />
            </div>
            {grp.rows.map((r) => (
              <div key={r.name} className={"row" + (sel[r.name] ? " is-sel" : "")}>
                <div>
                  <span
                    className={"cbox" + (sel[r.name] ? " is-on" : "")}
                    onClick={() => toggle(r.name)}
                  >
                    {sel[r.name] && <Ico name="check" size={11} />}
                  </span>
                </div>
                <div className="row__name">
                  <b>{r.name}</b>
                  <span className="tok">
                    {r.tok}
                    <span className="copy">
                      <Ico name="copy" size={12} />
                    </span>
                  </span>
                </div>
                <div>
                  <span className="conn">
                    <span className="ico">
                      <Ico name={r.conn === "MCP" ? "plug" : "command"} size={13} />
                    </span>
                    <b>{r.conn}</b>
                  </span>
                </div>
                <div>
                  <div className="scopes">{scopeChips(r.scopes)}</div>
                </div>
                <div>
                  {r.status === "active" ? (
                    <span className="stat stat--active">
                      <span className="dot" />
                      Aktiv
                    </span>
                  ) : (
                    <span className="stat stat--paused">
                      <span className="dot" />
                      Pausad
                    </span>
                  )}
                </div>
                <div className={"ar usage" + (r.usage === "—" ? " usage--never" : "")}>
                  {r.usage}
                </div>
                <div className={"ar cost" + (r.cost === "0,00 kr" ? " cost--zero" : "")}>
                  {r.cost}
                </div>
              </div>
            ))}
          </React.Fragment>
        ))}
      </div>

      {selCount > 0 && (
        <div
          style={{
            position: "sticky",
            bottom: 18,
            display: "flex",
            justifyContent: "center",
            marginTop: 18,
            pointerEvents: "none",
          }}
        >
          <div className="bulkbar" style={{ pointerEvents: "auto" }}>
            <span className="bulkbar__count">{selCount} valda</span>
            <button className="bulkbar__x" onClick={() => setSel({})}>
              <Ico name="x" size={14} />
            </button>
            <span className="bulkbar__sep" />
            <button className="bulkact">
              <Ico name="tag" size={14} />
              Tagga
            </button>
            <button className="bulkact">
              <Ico name="pause" size={14} />
              Spärra
            </button>
            <button className="bulkact bulkact--danger">
              <Ico name="trash" size={14} />
              Ta bort
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
function scopeChips(scopes) {
  const shown = scopes.slice(0, 2);
  const more = scopes.length - shown.length;
  return [
    ...shown.map((s) => (
      <span key={s} className="chip chip--scope">
        {s}
      </span>
    )),
    more > 0 ? (
      <span key="more" className="chip chip--more">
        +{more}
      </span>
    ) : null,
  ];
}

Object.assign(window, { Oversikt, Atkomst, Eyelabel });
