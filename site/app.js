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

  const TAG = { present: "", missing: "Not found", unknown: "Not checked" };
  const STATUS_ORDER = ["intact", "overdue", "changed", "unreachable", "lapsed"];

  const root = document.getElementById("root");
  const heroEl = document.getElementById("hero");
  const topEl = heroEl.parentElement;
  const records = new Map();
  let summary = null;
  let activeTab = "All";
  let statusFilter = null;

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
  const days = (n) => `${n.toLocaleString("en-GB")} ${n === 1 ? "day" : "days"}`;
  const reduceMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  // Home address carrying the selected category and status, so a filtered view can be shared.
  function homeHash() {
    const q = new URLSearchParams();
    if (activeTab !== "All") q.set("cat", activeTab);
    if (statusFilter) q.set("status", statusFilter);
    const s = q.toString();
    return s ? `#/?${s}` : "#/";
  }

  async function getJson(url) {
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }

  // One plain sentence on why a canary is not intact.
  function why(r) {
    if (r.status === "overdue" || r.status === "lapsed") {
      const last = `last dated ${canaryDay(r.canary_date)}`;
      if (r.days_overdue == null || !r.due_date) return `Past its stated update interval: ${last}.`;
      return `${days(r.days_overdue)} overdue: ${last}, renewal due ${canaryDay(r.due_date)}.`;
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

  function heroHtml() {
    const all = summary.providers;
    const n = all.length;
    const failing = all.filter((p) => !QUIET.has(p.status));
    const title = failing.length
      ? `<em>${failing.length}</em> of ${n} canaries ${failing.length === 1 ? "needs" : "need"} attention.`
      : all.every((p) => p.status === "intact")
        ? `<em>All ${n}</em> canaries are intact.`
        : `<em>No</em> canaries need attention.`;

    const count = (st) => all.filter((p) => p.status === st).length;
    const ordered = STATUS_ORDER.flatMap((st) => all.filter((p) => p.status === st));
    const segments = ordered
      .map((p, i) => {
        const side = i < n / 3 ? "l" : i >= (2 * n) / 3 ? "r" : "c";
        return `<a href="#/${esc(p.id)}" tabindex="-1" data-status="${esc(p.status)}" data-side="${side}" style="--i:${i}" data-tip="${esc(p.name)}: ${LABEL[p.status]}"></a>`;
      })
      .join("");
    const meterLabel = STATUS_ORDER.filter(count)
      .map((st) => `${count(st)} ${LABEL[st].toLowerCase()}`)
      .join(", ");
    const stats = STATUS_ORDER.map((st) => {
      const c = count(st);
      return `<button type="button" data-filter="${st}" data-status="${st}" data-zero="${c === 0}" aria-pressed="${statusFilter === st}"${c ? "" : " disabled"}><b>${c}</b><span>${LABEL[st]}</span></button>`;
    }).join("");

    return `
      <div class="hero">
        <div class="wrap">
          <h1 tabindex="-1">${title}</h1>
          ${checkedHtml()}
          <div class="meter" role="img" aria-label="${esc(meterLabel)}">${segments}</div>
          <div class="stats" role="group" aria-label="Filter the list by status">${stats}</div>
        </div>
      </div>`;
  }

  function homeHtml() {
    const all = summary.providers;
    const n = all.length;
    const failing = all.filter((p) => !QUIET.has(p.status)).sort((a, b) => SEVERITY[a.status] - SEVERITY[b.status]);

    const alerts = failing.length
      ? `<ul class="alerts">${failing
          .map(
            (p) => `<li><a href="#/${esc(p.id)}">
              <strong>${esc(p.name)}</strong>
              ${badge(p.status)}
              <span class="why">${esc(why(p))}</span>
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
        const on = c === activeTab;
        return `<button type="button" role="tab" data-tab="${esc(c)}" aria-controls="panel" aria-selected="${on}" tabindex="${on ? 0 : -1}">${esc(c)}<span>${count}</span></button>`;
      })
      .join("");

    const shown = all
      .filter((p) => (activeTab === "All" || p.category === activeTab) && (!statusFilter || p.status === statusFilter))
      .sort((a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base" }));
    const none = (s) => /^No /.test(s || "");
    const rows = shown.length
      ? shown
          .map(
            (p) => `<tr data-href="#/${esc(p.id)}">
          <td><a href="#/${esc(p.id)}">${esc(p.name)}</a>${p.schedule ? `<span class="sub">${esc(p.schedule)}</span>` : ""}</td>
          <td>${badge(p.status)}</td>
          <td>${p.matched_count} of ${p.expected_count}</td>
          <td>${p.canary_date ? esc(canaryDay(p.canary_date)) : '<span class="dim">No date</span>'}</td>
          <td>${none(p.schedule) ? `<span class="dim">${esc(p.schedule)}</span>` : esc(p.schedule || "")}</td>
          <td aria-hidden="true"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M6 3.5 10.5 8 6 12.5"/></svg></td>
        </tr>`
          )
          .join("")
      : `<tr class="none"><td colspan="6">No ${statusFilter ? LABEL[statusFilter].toLowerCase() + " " : ""}canaries${activeTab === "All" ? "" : ` in ${esc(activeTab)}`}.</td></tr>`;

    const filterNote = statusFilter
      ? `<p class="filter">Showing ${LABEL[statusFilter].toLowerCase()} only. <button type="button" data-filter="${statusFilter}">Show all</button></p>`
      : "";

    return `
      <div class="wrap home">
        <section>
          <div class="sec-head"><h2>Needs attention</h2></div>
          ${alerts}
        </section>

        <section id="list">
          <h2 class="plain">All canaries</h2>
          <div class="tabs-wrap"><div class="tabs" role="tablist" aria-label="Category">${tabs}</div></div>
          ${filterNote}
          <div role="tabpanel" id="panel" aria-label="${esc(activeTab)}">
          <table class="list">
            <colgroup><col class="c-name" /><col class="c-status" /><col class="c-count" /><col class="c-date" /><col class="c-sched" /><col class="c-go" /></colgroup>
            <thead><tr><th>Provider</th><th>Status</th><th>Statements found</th><th>Canary dated</th><th>Schedule</th><th></th></tr></thead>
            <tbody>${rows}</tbody>
          </table>
          </div>
        </section>
      </div>`;
  }

  /* ------------------------------------------------------------ provider */

  function ledeFor(r) {
    const n = r.expected_count;
    if (r.status === "intact") return `${n === 1 ? "The statement was" : `All ${n} statements were`} on the page, word for word, at the last check.`;
    if (r.status === "overdue" || r.status === "lapsed") return `${why(r)} The statements are unchanged.`;
    if (r.status === "changed") return why(r);
    return "The page did not load at the last check, so the statements could not be read.";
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

  // Quote the wording as it stands on the page; fragments from mid-sentence get a leading ellipsis.
  function quote(s) {
    const fragment = !s.under && /^[a-z]/.test(s.text);
    const lead = s.under ? `<span class="under">${esc(s.under)}</span> ` : "";
    return `${lead}“${fragment ? "… " : ""}${esc(s.text)}”`;
  }

  function providerHtml(rec) {
    const { provider, latest, history } = rec;

    const statements = latest.statements
      .map((s) => `<li data-state="${s.state}">${ICONS[s.state]}<span>${quote(s)}</span>${TAG[s.state] ? `<span class="tag">${TAG[s.state]}</span>` : ""}</li>`)
      .join("");

    let dated = null;
    if (latest.canary_date) {
      dated = esc(canaryDay(latest.canary_date));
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
      ["Canary page", `<a href="${esc(source)}" target="_blank" rel="noopener noreferrer">${esc(source.replace(/^https?:\/\/(www\.)?/, ""))}</a>`],
      dated && ["Canary dated", dated],
      provider.schedule && ["Stated schedule", esc(provider.schedule)],
      latest.due_date && ["Renewal due", esc(canaryDay(latest.due_date))],
      signature && ["Signature", signature],
      modified && ["Page last modified", esc(day(modified))],
      provider.notes && ["Note", esc(provider.notes)],
    ]
      .filter(Boolean)
      .map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`)
      .join("");

    const checks = rec.total_checks;
    const started = parse(rec.first_checked);
    // A 30-day strip with only a few bars in it reads as broken, so it waits for a week of checks.
    const daily =
      checks >= 7
        ? `<section>
            <div class="sec-head"><h2>Last 30 days</h2><span>${checks} checks recorded</span></div>
            ${daysHtml(history, latest.date)}
          </section>`
        : "";
    const lastChecked = parse(latest.checked_at);
    const extra =
      (lastChecked ? `<div><dt>Last checked</dt><dd>${esc(dateTime(lastChecked))}</dd></div>` : "") +
      (started ? `<div><dt>Monitored since</dt><dd>${esc(day(started))} <span class="dim">(${checks} ${checks === 1 ? "check" : "checks"})</span></dd></div>` : "");

    const historyHtml =
      history.length > 1
        ? `<section>
            <div class="sec-head"><h2>History</h2></div>
            <table class="history">
              <thead><tr><th>Checked</th><th>Result</th><th>Statements found</th><th>Canary dated</th></tr></thead>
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
        <a class="back" href="${homeHash()}">← All canaries</a>
        <p class="state">${badge(latest.status)}</p>
        <h1 tabindex="-1">${esc(provider.name)}</h1>
        <p class="lede">${esc(ledeFor(latest))}</p>

        <section>
          <div class="sec-head">
            <h2>Wording checked on the canary page</h2>
            <span>${latest.matched_count} of ${latest.expected_count} found</span>
          </div>
          <ul class="statements">${statements}</ul>
        </section>
        ${daily}
        <section>
          <div class="sec-head"><h2>Details</h2></div>
          <dl class="details">${rows}${extra}</dl>
        </section>
        ${historyHtml}
      </article>`;
  }

  /* -------------------------------------------------------------- router */

  function paintHome(withHero) {
    const all = summary.providers;
    const failing = all.filter((p) => !QUIET.has(p.status)).sort((a, b) => SEVERITY[a.status] - SEVERITY[b.status]);
    topEl.dataset.status = failing.length ? failing[0].status : "intact";
    if (withHero) heroEl.innerHTML = heroHtml();
    heroEl.querySelectorAll("[data-filter]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.filter === statusFilter)));
    root.innerHTML = homeHtml();
  }

  function clearHero() {
    heroEl.innerHTML = "";
    delete topEl.dataset.status;
  }

  function focusHeading() {
    const h = document.querySelector("#hero h1, #root h1");
    if (h) h.focus({ preventScroll: true });
  }

  let firstPaint = true;
  async function render() {
    const raw = location.hash.replace(/^#\/?/, "");
    const [path, query = ""] = raw.split("?");
    const id = decodeURIComponent(path);
    const first = firstPaint;
    firstPaint = false;

    if (!id) {
      const q = new URLSearchParams(query);
      if (q.has("cat")) activeTab = q.get("cat");
      if (q.has("status")) statusFilter = STATUS_ORDER.includes(q.get("status")) ? q.get("status") : null;
      document.title = "Have I Been Gagged?";
      paintHome(true);
      if (!first) focusHeading();
      return;
    }

    const known = summary.providers.find((p) => p.id === id);
    clearHero();
    if (!known) {
      document.title = "Not found · Have I Been Gagged?";
      root.innerHTML = `<div class="wrap provider"><a class="back" href="${homeHash()}">← All canaries</a><h1 tabindex="-1">Not found</h1><p class="lede">No canary is monitored at “${esc(id)}”.</p></div>`;
    } else {
      try {
        if (!records.has(id)) records.set(id, await getJson(`./data/providers/${id}/record.json`));
        document.title = `${known.name} · Have I Been Gagged?`;
        root.innerHTML = providerHtml(records.get(id));
      } catch (err) {
        root.innerHTML = `<p class="wrap empty">The record for ${esc(known.name)} could not be loaded (${esc(err.message)}).</p>`;
      }
    }
    window.scrollTo(0, 0);
    if (!first) focusHeading();
  }

  function repaintList(focusSelector) {
    const y = window.scrollY;
    paintHome(false);
    history.replaceState(null, "", homeHash());
    window.scrollTo(0, y);
    const el = focusSelector && document.querySelector(focusSelector);
    if (el) el.focus({ preventScroll: true });
  }

  function selectTab(name) {
    activeTab = name;
    repaintList(`[data-tab="${CSS.escape(name)}"]`);
  }

  function toggleFilter(st) {
    statusFilter = statusFilter === st ? null : st;
    repaintList(null);
    if (statusFilter) document.getElementById("list").scrollIntoView({ behavior: reduceMotion() ? "auto" : "smooth", block: "start" });
  }

  async function init() {
    try {
      summary = await getJson("./data/summary.json");
    } catch (err) {
      root.innerHTML = `<p class="wrap empty">The archive data could not be loaded (${esc(err.message)}).</p>`;
      return;
    }

    document.addEventListener("click", (ev) => {
      const filter = ev.target.closest("[data-filter]");
      if (filter) return toggleFilter(filter.dataset.filter);
      const tab = ev.target.closest("[data-tab]");
      if (tab) return selectTab(tab.dataset.tab);
      const row = ev.target.closest("tr[data-href]");
      if (row && !ev.target.closest("a") && !String(window.getSelection())) location.hash = row.dataset.href;
    });
    root.addEventListener("keydown", (ev) => {
      const tab = ev.target.closest("[data-tab]");
      if (!tab) return;
      const tabs = [...root.querySelectorAll("[data-tab]")];
      const i = tabs.indexOf(tab);
      const next = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1 }[ev.key];
      if (next == null) return;
      ev.preventDefault();
      selectTab(tabs[(next + tabs.length) % tabs.length].dataset.tab);
    });
    document.querySelector(".skip").addEventListener("click", (ev) => {
      ev.preventDefault();
      root.focus();
    });
    window.addEventListener("hashchange", render);
    render();
  }

  document.addEventListener("DOMContentLoaded", init);
})();
