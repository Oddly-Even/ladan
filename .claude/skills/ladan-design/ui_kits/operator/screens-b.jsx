/* Ladan operator UI kit — Wizard, Insikter (+drawer), Utvärdering, Öppna data */
const { useState: useStateB, useEffect: useEffectB } = React;

/* ===================== NY ÅTKOMST — WIZARD ===================== */
const WIZ_STEPS = [
  { t: "Namn & syfte", d: "Identitet" },
  { t: "Ytor", d: "Vad den når" },
  { t: "Behörighet", d: "Verktyg" },
  { t: "Granska", d: "Skapa" },
];
function Wizard({ onClose }) {
  const [step, setStep] = useStateB(0);
  const [name, setName] = useStateB("Bygglovsassistenten");
  const [surfaces, setSurfaces] = useStateB({ mcp: true, rest: false });
  const surfaceList = Object.entries({ mcp: "MCP", rest: "REST" })
    .filter(([k]) => surfaces[k])
    .map(([, v]) => v);

  return (
    <div style={overlay}>
      <div className="wiz" style={{ width: "min(860px, 94%)" }}>
        <div className="wiz__rail">
          <div className="wiz__mark">
            <Ico name="key" size={17} />
          </div>
          <h3>Ny åtkomst</h3>
          <p className="lede">Skapa en nyckel som ger en klient åtkomst till valda kunskapsytor.</p>
          <div className="steps">
            {WIZ_STEPS.map((s, i) => (
              <div
                key={i}
                className={
                  "step " + (i === step ? "is-current" : i < step ? "is-done" : "is-upcoming")
                }
                onClick={() => i < step && setStep(i)}
              >
                <span className="step__dot">
                  {i < step ? <Ico name="check" size={12} /> : i + 1}
                </span>
                <span className="step__t">
                  <b>{s.t}</b>
                  <span>{s.d}</span>
                </span>
              </div>
            ))}
          </div>
        </div>
        <div className="wiz__body">
          <div className="wiz__bhead">
            <h2>{WIZ_STEPS[step].t}</h2>
            <span className="sp" />
            <span className="stepn">STEG {step + 1} / 4</span>
          </div>

          {step === 0 && (
            <>
              <div className="field" style={{ marginTop: 22 }}>
                <label>Namn</label>
                <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
                <div className="fieldhint">Visas för klienter som ansluter.</div>
              </div>
            </>
          )}
          {step === 1 && (
            <>
              <div
                className="subhead"
                style={{ fontSize: 12.5, fontWeight: 600, margin: "22px 0 4px" }}
              >
                Ytor
              </div>
              <div className="fieldhint" style={{ marginBottom: 12 }}>
                Minst en yta krävs.
              </div>
              <div
                className="surf"
                style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}
              >
                <SurfCard
                  on={surfaces.mcp}
                  onClick={() => setSurfaces((s) => ({ ...s, mcp: !s.mcp }))}
                  name="MCP"
                  px="streamable"
                  desc="Standard MCP-server över Streamable HTTP."
                />
                <SurfCard
                  on={surfaces.rest}
                  onClick={() => setSurfaces((s) => ({ ...s, rest: !s.rest }))}
                  name="REST"
                  px="openapi"
                  desc="OpenAPI-verktygsserver för t.ex. OpenWebUI."
                />
              </div>
            </>
          )}
          {step === 2 && (
            <div className="togglelist" style={{ marginTop: 16 }}>
              <Tgl on title="search_knowledge" desc="Rankad sökning över korpusen." />
              <Tgl on title="describe_scope" desc="Alltid på — beskriver vad ytan täcker." />
              <Tgl title="deep_retrieve" desc="Flerstegs hämtning för svåra frågor." />
              <Tgl disabled title="Insyn" desc="Kräver minst en funktion ovan." />
            </div>
          )}
          {step === 3 && (
            <div className="preview" style={{ marginTop: 22 }}>
              <div className="preview__bar">
                <span className="lbl">Granska</span>
              </div>
              <div
                className="preview__body"
                style={{ padding: 14, display: "flex", flexDirection: "column", gap: 10 }}
              >
                <PRow k="Namn" v={name} />
                <PRow k="Ytor" v={surfaceList.join(" · ") || "—"} />
                <PRow
                  k="Endpoint"
                  v={
                    "…/mcp/" +
                    name
                      .toLowerCase()
                      .replace(/[^a-z]+/g, "-")
                      .slice(0, 16)
                  }
                  tok
                />
                <div className="prow" style={{ display: "flex", gap: 12, alignItems: "center" }}>
                  <span
                    className="pk"
                    style={{
                      fontFamily: "var(--font-mono)",
                      fontSize: 11,
                      color: "var(--muted)",
                      width: 92,
                    }}
                  >
                    Verktyg
                  </span>
                  <span className="pchips" style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                    <span className="chip chip--scope">search_knowledge</span>
                    <span className="chip chip--scope">describe_scope</span>
                  </span>
                </div>
              </div>
            </div>
          )}

          <div className="wiz__foot">
            <button className="linkbtn" style={ghostLink} onClick={onClose}>
              Avbryt
            </button>
            <span className="sp" />
            {step > 0 && (
              <button className="btn btn--ghost" onClick={() => setStep(step - 1)}>
                <Ico name="arrowLeft" size={15} />
                Tillbaka
              </button>
            )}
            {step < 3 ? (
              <button className="btn btn--primary" onClick={() => setStep(step + 1)}>
                Nästa
                <Ico name="arrowRight" size={15} />
              </button>
            ) : (
              <button className="btn btn--primary" onClick={onClose}>
                Skapa åtkomst
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
function SurfCard({ on, onClick, name, px, desc }) {
  return (
    <div className={"surfcard" + (on ? " is-on" : "")} onClick={onClick}>
      <span className="surfcard__ck">
        <Ico name="check" size={12} />
      </span>
      <div>
        <b>
          {name} <span className="px">{px}</span>
        </b>
        <p>{desc}</p>
      </div>
    </div>
  );
}
function Tgl({ on, disabled, title, desc }) {
  return (
    <div className={"tgl" + (on ? " is-on" : "") + (disabled ? " is-disabled" : "")}>
      <span className="tgl__ck">
        <Ico name="check" size={12} />
      </span>
      <div className="tgl__b">
        <b>{title}</b>
        <p>{desc}</p>
      </div>
    </div>
  );
}
function PRow({ k, v, tok }) {
  return (
    <div className="prow" style={{ display: "flex", gap: 12, alignItems: "center", fontSize: 13 }}>
      <span
        className="pk"
        style={{
          fontFamily: "var(--font-mono)",
          fontSize: 11,
          color: "var(--muted)",
          width: 92,
          flex: "none",
        }}
      >
        {k}
      </span>
      <span
        className="pv"
        style={{
          fontFamily: "var(--font-mono)",
          fontSize: 12.5,
          color: tok ? "var(--brand-strong)" : "var(--fg)",
        }}
      >
        {v}
      </span>
    </div>
  );
}

/* ===================== INSIKTER (+ DRAWER) ===================== */
const INSIGHTS = [
  {
    name: "Frågor om avgifter saknar svar",
    act: "Lägg till källa i Bygglov",
    ksyta: "Bygglov",
    vol: 27,
    sev: ["inga träffar", "låg täckning"],
    status: "open",
  },
  {
    name: "Återvinningstider per kommun",
    act: "Justera crawl-cadence",
    ksyta: "Avfall",
    vol: 18,
    sev: ["föråldrat"],
    status: "open",
  },
  {
    name: "Detaljplan — juridiska termer",
    act: "Aktivera omrankning",
    ksyta: "Detaljplan",
    vol: 11,
    sev: ["låg precision"],
    status: "open",
  },
  {
    name: "Öppettider återvinningscentral",
    act: "Åtgärdad",
    ksyta: "Avfall",
    vol: 6,
    sev: [],
    status: "done",
  },
];
const INS_COLS = "minmax(300px,2.6fr) 132px 110px 120px 40px";
function Insikter() {
  const [open, setOpen] = useStateB(null);
  return (
    <div className="page">
      <div className="page__top">
        <div className="grow">
          <h1 className="page__title">Insikter</h1>
          <p className="page__lede">
            Återkommande frågor som korpusen besvarar dåligt, grupperade i teman att åtgärda.
          </p>
        </div>
      </div>
      <div className="toolbar__count" style={{ marginTop: 22 }}>
        3 öppna teman · sorterat efter att åtgärda
      </div>
      <div className="tbl tbl--triage" style={{ marginTop: 14, "--cols": INS_COLS }}>
        <div className="tblgrid tbl__head">
          <div>Tema</div>
          <div>Allvar</div>
          <div>Kunskapsyta</div>
          <div className="ar">Frågor</div>
          <div />
        </div>
        {INSIGHTS.map((r, i) => (
          <div
            key={i}
            className={"row" + (r.status === "done" ? " row--muted" : "")}
            onClick={() => setOpen(r)}
            style={{ cursor: "pointer" }}
          >
            <div className="tinsight">
              <span className="tinsight__name">{r.name}</span>
              <span className="tinsight__act">
                <Ico name="arrowRight" size={13} />
                <span>{r.act}</span>
              </span>
            </div>
            <div>
              <div className="sevs">
                {r.sev.length ? (
                  r.sev.map((s, j) => (
                    <span key={j} className={"sev " + (j === 0 ? "sev--neg" : "sev--warn")}>
                      {s}
                    </span>
                  ))
                ) : (
                  <span className="tag tag--done">
                    <span className="dot" />
                    Åtgärdad
                  </span>
                )}
              </div>
            </div>
            <div className="ksyta">{r.ksyta}</div>
            <div className="ar">
              <span className="vol" style={{ justifyContent: "flex-end" }}>
                <span className="vol__n">{r.vol}</span>
                <span className="vol__bar">
                  <i style={{ width: (r.vol / 27) * 100 + "%" }} />
                </span>
              </span>
            </div>
            <div className="tchev">
              <Ico name="chevRight" size={15} />
            </div>
          </div>
        ))}
      </div>
      {open && <InsightDrawer row={open} onClose={() => setOpen(null)} />}
    </div>
  );
}
function InsightDrawer({ row, onClose }) {
  useEffectB(() => {
    const k = (e) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, []);
  return (
    <div style={drawerWrap}>
      <div style={scrim} onClick={onClose} />
      <div className="drawer" style={{ position: "absolute", top: 0, right: 0, bottom: 0 }}>
        <div className="drawer__head">
          <div className="hmain">
            <h2>{row.name}</h2>
            <div className="drawer__meta">
              <span className="tag tag--attn">
                <span className="dot" />
                Öppen
              </span>
              <span className="dsep">·</span>
              {row.ksyta}
              <span className="dsep">·</span>
              {row.vol} frågor
            </div>
          </div>
          <div className="drawer__close" onClick={onClose}>
            <span className="iconbtn">
              <Ico name="x" size={15} />
            </span>
            <kbd>Esc</kbd>
          </div>
        </div>
        <div className="drawer__body">
          <p className="drawer__lede">
            Klienter ställer frågor inom temat men korpusen returnerar svaga eller inga träffar.
            Föreslagen åtgärd baseras på signalen <i>inga träffar</i>.
          </p>

          <div className="dsect">
            <div className="dsect__lbl">
              <span className="eyelabel">Föreslagen åtgärd</span>
              <span className="aibadge">
                <Ico name="spark" size={11} /> AI
              </span>
            </div>
            <div className="suggestion">
              <div className="suggestion__txt">
                Lägg till en källa som täcker avgifter och taxor i kunskapsytan <b>{row.ksyta}</b>.
              </div>
              <div className="remed" style={{ marginTop: 14 }}>
                <div
                  className="remed__rec"
                  style={{ display: "flex", alignItems: "center", gap: 9, flexWrap: "wrap" }}
                >
                  <span className="reclbl">Rekommenderas</span>
                  <button className="btn btn--primary btn--sm">
                    <Ico name="plus" size={14} />
                    Lägg till källa i {row.ksyta}
                  </button>
                </div>
                <div
                  className="remed__alt"
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 7,
                    flexWrap: "wrap",
                    marginTop: 10,
                  }}
                >
                  <span className="lbl" style={{ fontSize: 12, color: "var(--muted)" }}>
                    eller
                  </span>
                  <span className="altchip">
                    <Ico name="refresh" size={13} />
                    Justera crawl
                  </span>
                  <span className="altchip">
                    <Ico name="target" size={13} />
                    Aktivera omrankning
                  </span>
                  <span className="altchip">
                    <Ico name="plus" size={13} />
                    Ny kunskapsyta
                  </span>
                </div>
              </div>
            </div>
          </div>

          <div className="dsect">
            <span className="eyelabel">Urval av frågor</span>
            <div style={{ marginTop: 10 }}>
              <Qrow q="Vad kostar ett bygglov för en altan?" />
              <Qrow q="Hur beräknas avgiften för strandskyddsdispens?" />
              <Qrow q="Finns det en taxa för förhandsbesked?" />
            </div>
            <a className="drawer__allq">
              <Ico name="list" size={13} />
              Visa alla 27 i frågeloggen
            </a>
          </div>

          <div className="dsect">
            <span className="eyelabel">Historik</span>
            <div style={{ marginTop: 8 }}>
              <Meta k="Senast sedd" v="3 timmar sedan" />
              <Meta k="Först upptäckt" v="12 dagar sedan" />
            </div>
          </div>
        </div>
        <div className="drawer__foot">
          <span className="kbdhint">J / K nästa insikt</span>
          <span className="sp" />
          <button className="btn btn--ghost btn--sm">
            Markera åtgärdad <kbd>E</kbd>
          </button>
          <button className="btn btn--ghost btn--sm">
            Avfärda <kbd>X</kbd>
          </button>
        </div>
      </div>
    </div>
  );
}
function Qrow({ q }) {
  return (
    <div className="qrow" style={{ marginBottom: 8 }}>
      <Ico name="search" size={14} />
      <span className="sp">{q}</span>
      <span className="arr">
        <Ico name="chevRight" size={14} />
      </span>
    </div>
  );
}
function Meta({ k, v }) {
  return (
    <div className="metarow">
      <span className="ml">{k}</span>
      <span className="mv">{v}</span>
    </div>
  );
}

/* ===================== UTVÄRDERING ===================== */
function Utvardering() {
  return (
    <div className="page">
      <button className="backlink">
        <Ico name="arrowLeft" size={14} />
        Utvärderingar
      </button>
      <div className="ehead">
        <div className="ehead__icon">
          <Ico name="flask" size={22} />
        </div>
        <div className="ehead__main">
          <div className="ehead__title">
            <h1>Bygglov — retrieval v3</h1>
            <span className="iconbtn" style={{ border: 0, background: "transparent" }}>
              <Ico name="pencil" size={15} />
            </span>
          </div>
          <div className="ehead__meta">
            <span className="mtok">12 frågor</span>
            <span className="dsep">·</span>facit 9 / 12 klart<span className="dsep">·</span>
            <span className="tag tag--attn">
              <span className="dot" />
              Ej redo
            </span>
          </div>
        </div>
      </div>
      <div className="tabbar" style={{ marginTop: 24 }}>
        <button className="tab is-active">
          Frågor <span className="badge badge--neutral">12</span>
        </button>
        <button className="tab">
          Körningar <span className="badge badge--neutral">0</span>
        </button>
      </div>

      <div className="sectcard" style={{ marginTop: 22 }}>
        <div className="callout callout--info">
          <div className="callout__lead">
            <Ico name="warn" size={15} />3 frågor saknar förväntade källor
          </div>
          <p>
            Kör utvärdering är inaktiverad tills facit är komplett.{" "}
            <a style={{ color: "var(--brand-strong)", fontWeight: 600 }}>
              Gå till första ofullständiga →
            </a>
          </p>
        </div>
        <div className="facit">
          <div className="facit__main">
            <div className="facit__q">Vad kostar ett bygglov för en altan?</div>
            <div className="facit__warn">
              <span className="sev sev--warn">Inga förväntade källor</span>
            </div>
            <a className="facit__fix">
              <Ico name="plus" size={13} />
              Lägg till förväntade källor
            </a>
          </div>
          <div className="facit__acts">
            <span className="iconbtn" style={{ border: 0, background: "transparent" }}>
              <Ico name="pencil" size={15} />
            </span>
          </div>
        </div>
      </div>

      <div className="sectcard" style={{ marginTop: 14, padding: 0 }}>
        <div className="bigempty">
          <div className="bigempty__ico">
            <Ico name="flask" size={22} />
          </div>
          <h4>Inga körningar än</h4>
          <p>
            Kör en utvärdering för att mäta hämtningskvaliteten mot ditt facit. Resultat blir
            jämförbara mellan körningar.
          </p>
          <div
            className="metricprev"
            style={{
              display: "grid",
              gap: 9,
              margin: "20px auto 4px",
              maxWidth: 360,
              width: "100%",
            }}
          >
            {[
              ["P@1", 0],
              ["MRR", 0],
              ["nDCG", 0],
              ["AI-domare", 0],
            ].map(([m]) => (
              <div
                key={m}
                className="metricprev__row"
                style={{ display: "flex", alignItems: "center", gap: 12 }}
              >
                <span
                  className="metricprev__lbl"
                  style={{
                    fontFamily: "var(--font-mono)",
                    fontSize: 11,
                    color: "var(--muted)",
                    width: 132,
                    textAlign: "left",
                  }}
                >
                  {m}
                </span>
                <span
                  className="metricprev__track"
                  style={{ flex: 1, height: 7, borderRadius: 4, background: "var(--surface-2)" }}
                />
              </div>
            ))}
          </div>
          <div className="bigempty__cta">
            <button className="btn btn--primary">Kör utvärdering</button>
          </div>
          <div className="bigempty__note" style={{ marginTop: 10 }}>
            Inaktiverad tills facit är komplett (9 / 12).
          </div>
        </div>
      </div>
    </div>
  );
}

/* ===================== ÖPPNA DATA ===================== */
const CATALOG = [
  {
    g: "Statistik",
    rows: [
      {
        name: "SCB — Befolkningsstatistik",
        desc: "Kommunens befolkning, ålder, hushåll.",
        typ: "DCAT",
        aktiv: "2 aktiva",
      },
      {
        name: "Kolada — Nyckeltal",
        desc: "Jämförelsetal för kommuner och regioner.",
        typ: "API",
        aktiv: null,
      },
    ],
  },
  {
    g: "Myndigheter",
    rows: [
      {
        name: "Socialstyrelsen — Föreskrifter",
        desc: "Författningssamling och vägledningar.",
        typ: "Crawl",
        aktiv: null,
      },
      {
        name: "dataportal.se — Datasets",
        desc: "Sök hela nationella dataportalen.",
        typ: "Katalog",
        aktiv: "1 aktiv",
      },
    ],
  },
];
function OppnaData() {
  return (
    <div className="page">
      <div className="page__top">
        <div className="grow">
          <h1 className="page__title">Öppna data</h1>
          <p className="page__lede">
            Kurerad källkatalog — installera svenska öppna-data-källor i ett klick.
          </p>
        </div>
      </div>
      <div className="toolbar" style={{ marginTop: 22 }}>
        <div className="search">
          <Ico name="search" size={15} />
          <input type="search" placeholder="Sök i källkatalogen…" />
        </div>
      </div>
      <div className="toolbar__count" style={{ marginTop: 14 }}>
        4 källor · 2 aktiva
      </div>
      <div
        className="tbl tbl--catalog"
        style={{ marginTop: 14, "--cols": "minmax(360px,3fr) 116px 132px" }}
      >
        <div className="tblgrid tbl__head">
          <div>Källa</div>
          <div>Typ</div>
          <div className="ar">Status</div>
        </div>
        {CATALOG.map((grp) => (
          <React.Fragment key={grp.g}>
            <div className="tbl__group">
              <span className="gname">{grp.g}</span>
              <span className="gline" />
            </div>
            {grp.rows.map((r) => (
              <div key={r.name} className="row">
                <div>
                  <div className="cat">
                    <span className="cat__ico">
                      <Ico name="database" size={17} />
                    </span>
                    <div>
                      <div className="cat__name">{r.name}</div>
                      <div className="cat__desc">{r.desc}</div>
                    </div>
                  </div>
                </div>
                <div>
                  <span className="badge badge--neutral">{r.typ}</span>
                </div>
                <div className="catact" style={{ display: "flex", justifyContent: "flex-end" }}>
                  {r.aktiv ? (
                    <span className="tag tag--ok">
                      <span className="dot" />
                      {r.aktiv}
                    </span>
                  ) : (
                    <button className="btn btn--ghost btn--sm">
                      <Ico name="plus" size={13} />
                      Lägg till
                    </button>
                  )}
                </div>
              </div>
            ))}
          </React.Fragment>
        ))}
      </div>
    </div>
  );
}

const overlay = {
  position: "absolute",
  inset: 0,
  display: "grid",
  placeItems: "center",
  padding: 28,
  background:
    "radial-gradient(120% 120% at 50% 0%, color-mix(in srgb, var(--fg) 6%, transparent), color-mix(in srgb, var(--fg) 22%, transparent))",
  zIndex: 20,
};
const ghostLink = {
  background: "none",
  border: 0,
  color: "var(--muted)",
  fontFamily: "var(--font-body)",
  fontSize: 13.5,
  cursor: "pointer",
};
const drawerWrap = { position: "absolute", inset: 0, zIndex: 30 };
const scrim = {
  position: "absolute",
  inset: 0,
  background: "var(--scrim, oklch(0.2 0.02 60 / 0.34))",
};

Object.assign(window, { Wizard, Insikter, Utvardering, OppnaData });
