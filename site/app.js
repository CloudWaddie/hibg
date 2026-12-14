(() => {
  "use strict";

  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const LABEL = { intact: "Intact", changed: "Changed", overdue: "Overdue", unreachable: "Unreachable", lapsed: "Lapsed" };
  const SEVERITY = { changed: 0, unreachable: 1, overdue: 2, lapsed: 3, intact: 4 };
  // Lapsed canaries stopped updating long ago, so they are listed but not raised as needing attention.
  const QUIET = new Set(["intact", "lapsed"]);
  const CATEGORY_ORDER = ["VPN", "Email", "Operating systems", "Hardware", "Hosting", "Other"];
  const ICONS = {
    present:
      '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="10" cy="10" r="8.2"/><path d="M6.4 10.3l2.4 2.4 4.8-5.2"/></svg>',
    missing:
      '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><circle cx="10" cy="10" r="8.2"/><path d="M6.5 10h7"/></svg>',
    unknown:
      '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-dasharray="2.4 2.6" aria-hidden="true"><circle cx="10" cy="10" r="8.2"/></svg>',
  };
  // Solid disc with a white glyph, one per status.
  const disc = (glyph) =>
    `<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="8" fill="currentColor"/><g fill="none" stroke="#fff" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${glyph}</g></svg>`;
  const STATUS_ICON = {
    intact: disc('<path d="M4.7 8.3l2.2 2.2 4.4-4.8"/>'),
    overdue: disc('<path d="M8 4.5V8l2.4 1.6"/>'),
    changed: disc('<path d="M8 4.4v4.2M8 11.4v.1"/>'),
    unreachable: disc('<path d="M5 8h6"/>'),
    lapsed: disc('<path d="M6.3 5.2v5.6M9.7 5.2v5.6"/>'),
  };
  const badge = (status) => `<span class="badge" data-status="${esc(status)}">${STATUS_ICON[status] || ""}${LABEL[status]}</span>`;

  const TAG = { present: "Present", missing: "Not found", unknown: "Not checked" };

  const root = document.getElementById("root");
  const heroEl = document.getElementById("hero");
  const topEl = heroEl.parentElement;
  const records = new Map();
  let summary = null;
  let activeTab = "All";

  const esc = (s) =>
    String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

  const pad = (n) => String(n).padStart(2, "0");
  const day = (d) => `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
  const dateTime = (d) => `${day(d)}, ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} UTC`;
  const parse = (s) => {
    const d = s ? new Date(s) : null;
    return d && !isNaN(d) ? d : null;
  };
  // Canary dates are either YYYY-MM-DD or a bare year.
  const canaryDay = (s) => (!s ? null : /^\d{4}$/.test(s) ? s : day(new Date(`${s}T00:00:00Z`)));
  const ago = (n) => (n === 0 ? "today" : n === 1 ? "1 day ago" : `${n.toLocaleString("en")} days ago`);
  const lower = (s) => s.charAt(0).toLowerCase() + s.slice(1);

  async function getJson(url) {
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }

  // One plain sentence on why a canary is not intact.
  function why(r, schedule) {
    if (r.status === "overdue" || r.status === "lapsed") {
      const n = r.days_overdue;
      const late = n != null && r.due_date ? `${n.toLocaleString("en-GB")} ${n === 1 ? "day" : "days"} overdue. Renewal was expected by ${canaryDay(r.due_date)}.` : "";
      return `${late} Last dated ${canaryDay(r.canary_date)}.`.trim();
    }
    if (r.status === "changed") {
      const gone = r.expected_count - r.matched_count;
      if (!gone) return "The canary's date could not be read from the page.";
      return `${gone} of ${r.expected_count} statements ${gone === 1 ? "was" : "were"} not found on the page.`;
    }
    return "The page could not be loaded at the last check.";
  }

  /* ---------------------------------------------------------------- home */

  function checkedHtml() {
    const d = parse(summary.generated_at);
    return d ? `<p class="checked">Last checked ${dateTime(d)}</p>` : "";
  }

  function homeHtml() {
    const all = summary.providers;
    const failing = all.filter((p) => !QUIET.has(p.status)).sort((a, b) => SEVERITY[a.status] - SEVERITY[b.status]);
    const n = all.length;
    const worst = failing.length ? failing[0].status : "intact";
    const title = failing.length
      ? `<em>${failing.length}</em> of ${n} canaries ${failing.length === 1 ? "needs" : "need"} attention.`
      : all.every((p) => p.status === "intact")
        ? `<em>All ${n}</em> canaries are intact.`
        : `<em>No</em> canaries need attention.`;

    const alerts = failing.length
      ? `<ul class="alerts">${failing
          .map(
            (p) => `<li><a href="#/${esc(p.id)}">
              <strong>${esc(p.name)}</strong>
              ${badge(p.status)}
              <span class="why">${esc(why(p, p.schedule))}</span>
            </a></li>`
          )
          .join("")}</ul>`
      : `<p class="all-clear">No canary needs attention after its last check.</p>`;

    const cats = CATEGORY_ORDER.filter((c) => all.some((p) => p.category === c));
    all.forEach((p) => cats.includes(p.category) || cats.push(p.category));
    if (activeTab !== "All" && !cats.includes(activeTab)) activeTab = "All";
    const tabs = ["All", ...cats]
      .map((c) => {
        const count = c === "All" ? n : all.filter((p) => p.category === c).length;
        return `<button type="button" role="tab" data-tab="${esc(c)}" aria-selected="${c === activeTab}">${esc(c)}<span>${count}</span></button>`;
      })
      .join("");

    const rows = all
      .filter((p) => activeTab === "All" || p.category === activeTab)
      .sort((a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base" }))
      .map(
        (p) => `<tr>
          <td><a href="#/${esc(p.id)}">${esc(p.name)}</a></td>
          <td>${badge(p.status)}</td>
          <td>${p.matched_count} of ${p.expected_count}</td>
          <td>${p.canary_date ? esc(canaryDay(p.canary_date)) : '<span class="dim">No date</span>'}</td>
          <td>${esc(p.schedule || "")}</td>
        </tr>`
      )
      .join("");

    const order = ["intact", "overdue", "changed", "unreachable", "lapsed"];
    const count = (st) => all.filter((p) => p.status === st).length;
    const segments = order
      .flatMap((st) => all.filter((p) => p.status === st))
      .map((p, i) => `<a href="#/${esc(p.id)}" data-status="${esc(p.status)}" style="--i:${i}" title="${esc(p.name)}: ${LABEL[p.status]}" aria-label="${esc(p.name)}: ${LABEL[p.status]}"></a>`)
      .join("");
    const stats = order
      .map((st) => `<div data-status="${st}" data-zero="${count(st) === 0}"><dd>${count(st)}</dd><dt>${LABEL[st]}</dt></div>`)
      .join("");

    const hero = `
      <div class="hero">
        <div class="wrap">
          <h1>${title}</h1>
          ${checkedHtml()}
          <div class="meter">${segments}</div>
          <dl class="stats">${stats}</dl>
        </div>
      </div>`;

    return [worst, hero, `
      <div class="wrap home">
        <section>
          <div class="sec-head">
            <h2>Needs attention</h2>
            <span>${failing.length} of ${n}</span>
          </div>
          ${alerts}
        </section>

        <section>
          <div class="tabs" role="tablist" aria-label="Category">${tabs}</div>
          <table class="list">
            <thead><tr><th>Provider</th><th>Status</th><th>Statements</th><th>Canary dated</th><th>Schedule</th></tr></thead>
            <tbody>${rows}</tbody>
          </table>
        </section>
      </div>`];
  }

  /* ------------------------------------------------------------ provider */

  function headline(name, r, schedule) {
    const n = r.expected_count;
    if (r.status === "intact") {
      const all = n === 1 ? "The statement was" : `All ${n} statements were`;
      return [`${name}’s canary is intact.`, `${all} on the page, word for word, at the last check.`];
    }
    if (r.status === "overdue") return [`${name}’s canary is overdue.`, `The statements are unchanged. ${why(r, schedule)}`];
    if (r.status === "lapsed") return [`${name}’s canary has lapsed.`, `The statements are unchanged, but it is more than a year past due. ${why(r, schedule)}`];
    if (r.status === "changed") return [`${name}’s canary has changed.`, why(r, schedule)];
    return [`${name}’s canary could not be reached.`, "The page did not load at the last check, so the statements could not be read."];
  }

  function daysHtml(history, lastDate) {
    const byDate = new Map(history.map((h) => [h.date, h]));
    const end = new Date(`${lastDate}T00:00:00Z`);
    let cells = "";
    let first = null;
    for (let i = 29; i >= 0; i--) {
      const d = new Date(end.getTime() - i * 86400000);
      first = first || d;
      const h = byDate.get(d.toISOString().slice(0, 10));
      cells += h
        ? `<i data-status="${esc(h.status)}" title="${day(d)}: ${LABEL[h.status]}"></i>`
        : `<i title="${day(d)}: no check"></i>`;
    }
    return `
      <div class="days" role="img" aria-label="Daily results for the last 30 days">${cells}</div>
      <div class="days-axis"><span>${day(first)}</span><span>${day(end)}</span></div>`;
  }

  function providerHtml(rec) {
    const { provider, latest, history } = rec;
    const [title, lede] = headline(provider.name, latest, provider.schedule);

    const statements = latest.statements
      .map((s) => `<li data-state="${s.state}">${ICONS[s.state]}<span>${esc(s.text)}</span><span class="tag">${TAG[s.state]}</span></li>`)
      .join("");

    let dated = null;
    if (latest.canary_date) {
      dated = esc(canaryDay(latest.canary_date));
      if (latest.age_days != null) dated += ` <span class="dim">(${ago(latest.age_days)})</span>`;
      if (provider.date_source === "pgp_signature") dated += ` <span class="dim">from the signature</span>`;
    }
    const signature =
      latest.signed == null
        ? null
        : latest.signed
          ? "PGP signature on the page. This monitor does not verify it."
          : "No PGP signature on the page.";
    const modified = parse(latest.last_modified);
    const source = latest.source_url || provider.canary_url;

    const rows = [
      ["Source", `<a href="${esc(source)}" target="_blank" rel="noopener noreferrer">${esc(source.replace(/^https?:\/\/(www\.)?/, ""))}</a>`],
      dated && ["Canary dated", dated],
      provider.schedule && ["Stated schedule", esc(provider.schedule)],
      latest.due_date && ["Next expected", esc(canaryDay(latest.due_date)) + (latest.days_overdue ? ` <span class="dim">(${latest.days_overdue.toLocaleString("en-GB")} ${latest.days_overdue === 1 ? "day" : "days"} overdue)</span>` : "")],
      signature && ["Signature", signature],
      modified && ["Page last modified", esc(day(modified))],
      provider.notes && ["Note", esc(provider.notes)],
    ]
      .filter(Boolean)
      .map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`)
      .join("");

    const checks = rec.total_checks;
    const historyHtml =
      history.length > 1
        ? `<section>
            <div class="sec-head"><h2>History</h2></div>
            <table class="history">
              <thead><tr><th>Checked</th><th>Result</th><th>Statements</th><th>Canary dated</th></tr></thead>
              <tbody>${[...history]
                .reverse()
                .map((h) => {
                  const missing = (h.missing || []).length
                    ? `<tr><td colspan="4"><pre class="diff">${esc(h.missing.map((m) => `Not found: ${m}`).join("\n"))}</pre></td></tr>`
                    : "";
                  return `<tr>
                    <td>${day(new Date(`${h.date}T00:00:00Z`))}</td>
                    <td data-status="${esc(h.status)}">${LABEL[h.status]}</td>
                    <td>${h.matched_count} of ${h.expected_count}</td>
                    <td>${esc(canaryDay(h.canary_date) || "–")}</td>
                  </tr>${missing}`;
                })
                .join("")}</tbody>
            </table>
          </section>`
        : "";

    return `
      <article class="wrap provider" data-status="${esc(latest.status)}">
        <a class="back" href="#/">← All canaries</a>
        <p class="state">${badge(latest.status)}</p>
        <h1>${esc(title)}</h1>
        <p class="lede">${esc(lede)}</p>

        <section>
          <div class="sec-head">
            <h2>Statements checked</h2>
            <span>${latest.matched_count} of ${latest.expected_count} present</span>
          </div>
          <ul class="statements">${statements}</ul>
        </section>

        <section>
          <div class="sec-head">
            <h2>Last 30 days</h2>
            <span>${checks} ${checks === 1 ? "check" : "checks"} recorded</span>
          </div>
          ${daysHtml(history, latest.date)}
        </section>

        <section>
          <div class="sec-head"><h2>Details</h2></div>
          <dl class="details">${rows}</dl>
        </section>
        ${historyHtml}
      </article>`;
  }

  /* -------------------------------------------------------------- router */

  function paintHome(withHero) {
    const [worst, hero, body] = homeHtml();
    topEl.dataset.status = worst;
    if (withHero) heroEl.innerHTML = hero;
    root.innerHTML = body;
  }

  function clearHero() {
    heroEl.innerHTML = "";
    delete topEl.dataset.status;
  }

  async function render() {
    const id = decodeURIComponent(location.hash.replace(/^#\/?/, ""));
    const known = id && summary.providers.find((p) => p.id === id);
    if (!known) {
      document.title = "Have I Been Gagged?";
      paintHome(true);
      return;
    }
    try {
      if (!records.has(id)) records.set(id, await getJson(`./data/providers/${id}/record.json`));
      document.title = `${known.name} · Have I Been Gagged?`;
      clearHero();
      root.innerHTML = providerHtml(records.get(id));
    } catch (err) {
      clearHero();
      root.innerHTML = `<p class="wrap empty">The record for ${esc(known.name)} could not be loaded (${esc(err.message)}).</p>`;
    }
    window.scrollTo(0, 0);
  }

  async function init() {
    try {
      summary = await getJson("./data/summary.json");
    } catch (err) {
      root.innerHTML = `<p class="wrap empty">The archive data could not be loaded (${esc(err.message)}).</p>`;
      return;
    }
    const checked = parse(summary.generated_at);
    if (checked) document.getElementById("last-checked").textContent = `Last checked ${dateTime(checked)}.`;

    root.addEventListener("click", (ev) => {
      const tab = ev.target.closest("[data-tab]");
      if (!tab) return;
      activeTab = tab.dataset.tab;
      const y = window.scrollY;
      paintHome(false);
      window.scrollTo(0, y);
      root.querySelector(`[data-tab="${CSS.escape(activeTab)}"]`).focus();
    });
    window.addEventListener("hashchange", render);
    render();
  }

  document.addEventListener("DOMContentLoaded", init);
})();
