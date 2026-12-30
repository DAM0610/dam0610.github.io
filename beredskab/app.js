import {
  APP_VERSION,
  CATEGORIES,
  CHECKLIST_ITEMS,
  DR_FM_TABLE,
  ESTIMATES,
  FOOD_SUGGESTIONS_3D,
  NATIONAL_NUMBERS,
  RADIO_INFO,
  REGIONS,
  SHELTER_INFO,
  ACTION_PLANS,
} from "./data.js";
import {
  buildShoppingList,
  daysUntilExpiry,
  evaluateChecklist,
  findNearestRegion,
  formatDa,
  getExpiryWatch,
  getRegionById,
  isMonthlyCheckDue,
} from "./logic.js";
import {
  deleteContact,
  deleteInventoryItem,
  deleteShoppingExtra,
  exportBackup,
  getAllState,
  getBarcodeEntry,
  importBackup,
  putBarcodeEntry,
  putContact,
  putInventoryItem,
  putShoppingExtra,
  saveManualChecks,
  saveSettings,
  saveShoppingChecked,
} from "./db.js";
import {
  CameraBarcodeScanner,
  downscaleImageFile,
  lookupOpenFoodFacts,
} from "./scanner.js";

const ui = {
  tab: "overblik",
  lagerCategory: "alle",
  lagerSearch: "",
  activePlanId: ACTION_PLANS[0].id,
  contactsViewMode: "region", // "region" | "hele_landet"
  state: null,
  activeScanner: null,
};

const mainEl = document.getElementById("app-main");
const modalBackdrop = document.getElementById("modal-backdrop");
const modalTitle = document.getElementById("modal-title");
const modalBody = document.getElementById("modal-body");
const toastEl = document.getElementById("toast");
const offlineEl = document.getElementById("offline-indicator");

let toastTimer = null;
function showToast(msg) {
  toastEl.textContent = msg;
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toastEl.hidden = true; }, 3200);
}

function esc(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function uid() {
  return (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + "-" + Math.random().toString(16).slice(2));
}

function openModal(title, html, onMount) {
  closeModal();
  modalTitle.textContent = title;
  modalBody.innerHTML = html;
  modalBackdrop.hidden = false;
  if (onMount) onMount(modalBody);
}

function closeModal() {
  if (ui.activeScanner) {
    ui.activeScanner.stop();
    ui.activeScanner = null;
  }
  modalBackdrop.hidden = true;
  modalBody.innerHTML = "";
}

function updateOnlineBadge() {
  offlineEl.hidden = navigator.onLine;
}

function updateTopbar() {
  const days = ui.state.settings.targetDays;
  document.getElementById("btn-days-3").classList.toggle("active", days === 3);
  document.getElementById("btn-days-7").classList.toggle("active", days === 7);
  for (const btn of document.querySelectorAll(".tab-btn")) {
    if (btn.dataset.tab === ui.tab) btn.setAttribute("aria-current", "page");
    else btn.removeAttribute("aria-current");
  }
}

async function reloadState(renderAfter = true) {
  ui.state = await getAllState();
  updateTopbar();
  if (renderAfter) render();
}

function render() {
  if (!ui.state) return;
  updateTopbar();
  if (ui.tab === "overblik") renderOverblik();
  else if (ui.tab === "lager") renderLager();
  else if (ui.tab === "planer") renderPlaner();
  else if (ui.tab === "kontakter") renderKontakter();
  else if (ui.tab === "indkoeb") renderIndkoeb();
}

// ============================================================
// TAB 1: OVERBLIK
// ============================================================
function renderOverblik() {
  const { settings, inventory, manualChecks } = ui.state;
  const days = settings.targetDays;
  const region = getRegionById(settings.region);
  const evalRes = evaluateChecklist(inventory, manualChecks, settings, days);
  const expiry = getExpiryWatch(inventory, new Date(), 30);
  const { totals } = evalRes;

  const scoreClass = evalRes.readinessScore >= 85 ? "ok" : evalRes.readinessScore >= 40 ? "" : "warn";

  // Grupper tjekliste pr. kategori
  const activeCategories = CATEGORIES.filter((c) => !c.petsOnly || settings.hasPets);
  const checklistHtml = activeCategories.map((cat) => {
    const rows = evalRes.rows.filter((r) => r.category === cat.id);
    if (!rows.length) return "";
    const doneCount = rows.filter((r) => r.covered).length;
    return `
      <div class="section">
        <div class="section-head">
          <h2>${esc(cat.name)}</h2>
          <span class="mono muted">${doneCount}/${rows.length}</span>
        </div>
        <ul class="list">
          ${rows.map((row) => `
            <li class="list-row">
              <button type="button" class="chk-btn" data-toggle-check="${esc(row.id)}" aria-label="Afkryds ${esc(row.title)}">
                <span class="chk-box ${row.covered ? "checked" : ""}">
                  ${row.covered ? '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3"><polyline points="20 6 9 17 4 12"></polyline></svg>' : ""}
                </span>
              </button>
              <div class="row-main">
                <div class="row-title">${esc(row.title)}</div>
                <div class="row-meta">${esc(row.detail)}</div>
                <div class="${row.covered ? "status-ok" : "status-gap"} mono">${esc(row.statusText)}</div>
                <div class="source-note">Kilde: ${esc(row.source)}</div>
              </div>
              <div class="row-actions">
                <button type="button" class="btn btn-small" data-add-for="${esc(row.id)}">+ Lager</button>
              </div>
            </li>
          `).join("")}
        </ul>
      </div>
    `;
  }).join("");

  const gapsHtml = evalRes.topGaps.length === 0
    ? `<p class="status-ok">Alle punkter på tjeklisten for ${days} døgn er dækket.</p>`
    : `<ul class="list">
        ${evalRes.topGaps.map((g) => `
          <li class="list-row">
            <div class="row-main">
              <div class="row-title">${esc(g.title)}</div>
              <div class="status-gap mono">${esc(g.statusText)}</div>
            </div>
            <button type="button" class="btn btn-small" data-add-for="${esc(g.id)}">Tilføj</button>
          </li>
        `).join("")}
      </ul>`;

  const expiryAll = [...expiry.expired, ...expiry.expiringSoon];
  const expiryHtml = expiryAll.length === 0
    ? `<p class="muted">Ingen varer udløber inden for de næste 30 dage.</p>`
    : `<ul class="list">
        ${expiryAll.map((it) => `
          <li class="list-row">
            <div class="row-main">
              <div class="row-title">${esc(it.name)} (${it.count} stk.)</div>
              <div class="${it.daysLeft < 0 ? "status-gap" : "status-warn"} mono">
                ${it.daysLeft < 0 ? `Udløbet for ${Math.abs(it.daysLeft)} dage siden (${esc(it.expiryDate)})` : `Udløber om ${it.daysLeft} dage (${esc(it.expiryDate)})`}
              </div>
            </div>
            <button type="button" class="btn btn-small" data-mark-used="${esc(it.id)}">Brugt</button>
          </li>
        `).join("")}
      </ul>`;

  mainEl.innerHTML = `
    <section class="section">
      <div class="score-row">
        <div>
          <h1>Parathed (${days} døgn)</h1>
          <div class="muted">Husstand: ${settings.persons} ${settings.persons === 1 ? "person" : "personer"}${settings.hasPets ? " og dyr" : ""}</div>
        </div>
        <div class="score-big mono">${evalRes.readinessScore}%</div>
      </div>
      <div class="meter" role="progressbar" aria-valuenow="${evalRes.readinessScore}" aria-valuemin="0" aria-valuemax="100">
        <div class="meter-fill ${scoreClass}" style="width:${evalRes.readinessScore}%"></div>
      </div>
      <div class="stock-grid">
        <div>
          <div class="stock-metric-label">Drikkevand</div>
          <div class="stock-metric-val mono">${formatDa(totals.waterLiters)} af ${formatDa(totals.waterTargetL)} L</div>
          <div class="source-note">3 L/person/døgn (pjece s. 4)</div>
        </div>
        <div>
          <div class="stock-metric-label">Mad på lager</div>
          <div class="stock-metric-val mono">${formatDa(totals.foodDays)} af ${days} døgn</div>
          <div class="source-note">${ESTIMATES.kcalSourceLabel} <span class="estimate-tag">Skøn</span></div>
        </div>
      </div>
    </section>

    <section class="section">
      <div class="section-head">
        <h2>Akutte numre (ét tryk)</h2>
        <span class="muted">${esc(region.shortName)}</span>
      </div>
      <div class="quick-emergency">
        <a class="call-quick alarm" href="tel:112">
          <span class="call-quick-num">112</span>
          <span class="call-quick-lbl">Akut hjælp</span>
        </a>
        <a class="call-quick" href="tel:114">
          <span class="call-quick-num">114</span>
          <span class="call-quick-lbl">Politiet</span>
        </a>
        <a class="call-quick" href="tel:${esc(region.laegevagtTel)}">
          <span class="call-quick-num">${esc(region.laegevagtNumber)}</span>
          <span class="call-quick-lbl">${esc(region.laegevagtLabel)}</span>
        </a>
      </div>
      <div class="source-note">Kilde: Forberedt på kriser (2026), s. 21. Skift region under Kontakter.</div>
    </section>

    <section class="section">
      <div class="section-head">
        <h2>Vigtigste mangler</h2>
        <span class="muted">Top 3</span>
      </div>
      ${gapsHtml}
    </section>

    <section class="section">
      <div class="section-head">
        <h2>Udløbsvagt</h2>
        <span class="muted">Inden for 30 dage</span>
      </div>
      ${expiryHtml}
    </section>

    ${checklistHtml}
  `;

  mainEl.querySelectorAll("[data-toggle-check]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.toggleCheck;
      const next = { ...ui.state.manualChecks };
      next[id] = !next[id];
      if (!next[id]) delete next[id];
      await saveManualChecks(next);
      await reloadState();
    });
  });

  mainEl.querySelectorAll("[data-add-for]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const entry = CHECKLIST_ITEMS.find((c) => c.id === btn.dataset.addFor);
      openItemModal({
        category: entry?.category || "mad",
        checklistId: entry?.id || "",
        name: entry?.kind === "water" ? "Drikkevand" : (entry?.kind === "cash" ? "Kontanter" : ""),
        unit: entry?.kind === "water" ? "L" : (entry?.kind === "food" ? "kcal" : (entry?.kind === "cash" ? "kr" : "stk")),
        amount: entry?.kind === "water" ? 1.5 : (entry?.kind === "cash" ? 250 : 1),
      });
    });
  });

  mainEl.querySelectorAll("[data-mark-used]").forEach((btn) => {
    btn.addEventListener("click", () => handleMarkUsed(btn.dataset.markUsed));
  });
}

// ============================================================
// TAB 2: LAGER
// ============================================================
function renderLager() {
  const { settings, inventory } = ui.state;
  const activeCategories = CATEGORIES.filter((c) => !c.petsOnly || settings.hasPets);
  const q = ui.lagerSearch.trim().toLowerCase();

  const filtered = inventory.filter((it) => {
    if (ui.lagerCategory !== "alle" && it.category !== ui.lagerCategory) return false;
    if (q) {
      const hay = `${it.name} ${it.location || ""} ${it.barcode || ""}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  }).sort((a, b) => {
    // Sorter efter tidligste udløbsdato først
    if (a.expiryDate && b.expiryDate) return a.expiryDate.localeCompare(b.expiryDate);
    if (a.expiryDate) return -1;
    if (b.expiryDate) return 1;
    return (a.name || "").localeCompare(b.name || "", "da");
  });

  const rowsHtml = filtered.length === 0
    ? `<p class="muted">Ingen varer på lager matcher filteret. Scan en stregkode eller tilføj en vare ovenfor.</p>`
    : `<ul class="list">
        ${filtered.map((it) => {
          const expDays = daysUntilExpiry(it.expiryDate);
          let expLabel = "";
          if (expDays !== null) {
            if (expDays < 0) expLabel = `<span class="status-gap mono">Udløbet ${esc(it.expiryDate)}</span>`;
            else if (expDays <= 30) expLabel = `<span class="status-warn mono">Udløber ${esc(it.expiryDate)} (${expDays} d.)</span>`;
            else expLabel = `<span class="muted mono">Udløber ${esc(it.expiryDate)}</span>`;
          }
          const catName = CATEGORIES.find((c) => c.id === it.category)?.name || it.category;
          const unitLabel = it.unit === "doegn" ? "døgn" : it.unit;
          return `
            <li class="list-row">
              ${it.photo ? `<img class="item-thumb" src="${esc(it.photo)}" alt="${esc(it.name)}">` : ""}
              <div class="row-main">
                <div class="row-title">${esc(it.name)}</div>
                <div class="row-meta">
                  ${esc(catName)} — <span class="mono">${formatDa(it.amount)} ${esc(unitLabel)} pr. stk.</span>
                  ${it.location ? ` — Placering: ${esc(it.location)}` : ""}
                </div>
                ${expLabel ? `<div class="row-meta">${expLabel}</div>` : ""}
                <div class="btn-row" style="margin-top:8px">
                  <div class="count-stepper">
                    <button type="button" data-dec="${esc(it.id)}" aria-label="Mindsk antal">−</button>
                    <span>${it.count}</span>
                    <button type="button" data-inc="${esc(it.id)}" aria-label="Øg antal">+</button>
                  </div>
                  <button type="button" class="btn btn-small" data-used="${esc(it.id)}">Brugt</button>
                  <button type="button" class="btn btn-small" data-edit="${esc(it.id)}">Rediger</button>
                </div>
              </div>
            </li>
          `;
        }).join("")}
      </ul>`;

  mainEl.innerHTML = `
    <section class="section">
      <div class="section-head">
        <h1>Hjemmeberedskab</h1>
        <span class="mono muted">${inventory.length} ${inventory.length === 1 ? "vare" : "varer"}</span>
      </div>
      <div class="btn-row" style="margin-bottom:12px">
        <button type="button" class="btn btn-primary" id="btn-scan-barcode">Scan stregkode</button>
        <button type="button" class="btn" id="btn-add-item">Tilføj vare eller foto</button>
      </div>
      <div class="filter-bar">
        <input type="search" id="lager-search" class="input" placeholder="Søg på navn, placering eller stregkode..." value="${esc(ui.lagerSearch)}" style="flex:1 1 200px">
        <select id="lager-cat" class="select" aria-label="Filtrér efter kategori" style="flex:0 1 220px">
          <option value="alle">Alle kategorier</option>
          ${activeCategories.map((c) => `<option value="${esc(c.id)}" ${ui.lagerCategory === c.id ? "selected" : ""}>${esc(c.name)}</option>`).join("")}
        </select>
      </div>
      ${rowsHtml}
    </section>

    <section class="section">
      <details>
        <summary>Fødevarestyrelsens forslag til mad (1 person, 3 døgn)</summary>
        <ul class="phase-list" style="margin-top:8px">
          ${FOOD_SUGGESTIONS_3D.map((s) => `<li>${esc(s)}</li>`).join("")}
        </ul>
        <div class="source-note">Kilde: Forberedt på kriser (2026), s. 7 / Fødevarestyrelsen.</div>
      </details>
    </section>
  `;

  document.getElementById("btn-scan-barcode").addEventListener("click", openScannerModal);
  document.getElementById("btn-add-item").addEventListener("click", () => openItemModal({}));
  document.getElementById("lager-search").addEventListener("input", (e) => {
    ui.lagerSearch = e.target.value;
    renderLager();
    const el = document.getElementById("lager-search");
    if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
  });
  document.getElementById("lager-cat").addEventListener("change", (e) => {
    ui.lagerCategory = e.target.value;
    renderLager();
  });

  mainEl.querySelectorAll("[data-inc]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const it = ui.state.inventory.find((x) => x.id === btn.dataset.inc);
      if (!it) return;
      await putInventoryItem({ ...it, count: (Number(it.count) || 0) + 1 });
      await reloadState();
    });
  });

  mainEl.querySelectorAll("[data-dec]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const it = ui.state.inventory.find((x) => x.id === btn.dataset.dec);
      if (!it) return;
      const nextCount = (Number(it.count) || 0) - 1;
      if (nextCount <= 0) await deleteInventoryItem(it.id);
      else await putInventoryItem({ ...it, count: nextCount });
      await reloadState();
    });
  });

  mainEl.querySelectorAll("[data-used]").forEach((btn) => {
    btn.addEventListener("click", () => handleMarkUsed(btn.dataset.used));
  });

  mainEl.querySelectorAll("[data-edit]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const it = ui.state.inventory.find((x) => x.id === btn.dataset.edit);
      if (it) openItemModal(it);
    });
  });
}

async function handleMarkUsed(itemId) {
  const it = ui.state.inventory.find((x) => x.id === itemId);
  if (!it) return;
  const nextCount = (Number(it.count) || 0) - 1;
  if (nextCount <= 0) await deleteInventoryItem(it.id);
  else await putInventoryItem({ ...it, count: nextCount });

  await putShoppingExtra({
    id: "used:" + uid(),
    sourceType: "used",
    checklistId: it.checklistId || "",
    category: it.category || "mad",
    title: it.name,
    reason: "Brugt fra lageret (rotation)",
    checked: false,
  });
  showToast(`"${it.name}" markeret brugt og lagt på indkøbslisten.`);
  await reloadState();
}

// ============================================================
// TAB 3: PLANER
// ============================================================
function renderPlaner() {
  const { settings, inventory, manualChecks } = ui.state;
  const region = getRegionById(settings.region);
  const plan = ACTION_PLANS.find((p) => p.id === ui.activePlanId) || ACTION_PLANS[0];
  const evalRes = evaluateChecklist(inventory, manualChecks, settings, settings.targetDays);

  const fmtStep = (s) => esc(s.replace("{RADIO}", region.primaryRadio));

  const linkedRows = plan.linkedChecklistIds
    .map((id) => evalRes.rows.find((r) => r.id === id))
    .filter(Boolean);

  mainEl.innerHTML = `
    <section class="section">
      <div class="section-head">
        <h1>Handleplaner</h1>
        <span class="muted">${esc(region.shortName)}</span>
      </div>
      <div class="plan-tabs" role="tablist" aria-label="Vælg krisescenarie">
        ${ACTION_PLANS.map((p) => `
          <button type="button" class="plan-select-btn ${p.id === plan.id ? "active" : ""}" data-plan="${esc(p.id)}" role="tab" aria-selected="${p.id === plan.id}">
            <span>
              <strong>${esc(p.title)}</strong><br>
              <span class="muted">${esc(p.subtitle)}</span>
            </span>
          </button>
        `).join("")}
      </div>
    </section>

    <section class="section">
      <h2>${esc(plan.title)}</h2>
      <div class="source-note" style="margin-bottom:10px">Kilde: ${esc(plan.source)}</div>

      <div class="phase-block">
        <div class="phase-title urgent">Gør nu</div>
        <ol class="phase-list">
          ${plan.now.map((step) => `<li>${fmtStep(step)}</li>`).join("")}
        </ol>
      </div>

      <div class="phase-block">
        <div class="phase-title">Den første time</div>
        <ol class="phase-list">
          ${plan.firstHour.map((step) => `<li>${fmtStep(step)}</li>`).join("")}
        </ol>
      </div>

      <div class="phase-block">
        <div class="phase-title">De første 3 døgn</div>
        <ol class="phase-list">
          ${plan.threeDays.map((step) => `<li>${fmtStep(step)}</li>`).join("")}
        </ol>
      </div>

      <div class="phase-block">
        <h3>Relevant udstyr fra dit lager</h3>
        <ul class="list">
          ${linkedRows.map((row) => `
            <li class="list-row">
              <div class="row-main">
                <div class="row-title">${esc(row.title)}</div>
                <div class="${row.covered ? "status-ok" : "status-gap"} mono">${esc(row.statusText)}</div>
                ${row.linkedItems.length > 0 ? `<div class="row-meta">Placering: ${esc(row.linkedItems.map((i) => i.location || i.name).join(", "))}</div>` : ""}
              </div>
              <button type="button" class="btn btn-small" data-go-lager="${esc(row.category)}">Se i lager</button>
            </li>
          `).join("")}
        </ul>
      </div>
    </section>
  `;

  mainEl.querySelectorAll("[data-plan]").forEach((btn) => {
    btn.addEventListener("click", () => {
      ui.activePlanId = btn.dataset.plan;
      renderPlaner();
    });
  });

  mainEl.querySelectorAll("[data-go-lager]").forEach((btn) => {
    btn.addEventListener("click", () => {
      ui.lagerCategory = btn.dataset.goLager;
      ui.tab = "lager";
      render();
    });
  });
}

// ============================================================
// TAB 4: KONTAKTER OG NØDINFO (HELE DANMARK)
// ============================================================
function renderKontakter() {
  const { settings, contacts } = ui.state;
  const region = getRegionById(settings.region);
  const showAll = ui.contactsViewMode === "hele_landet";

  const fmRows = showAll
    ? DR_FM_TABLE
    : DR_FM_TABLE.filter((r) => r.regionId === region.id);

  const regionalNumbersHtml = showAll
    ? REGIONS.map((r) => `
        <li class="list-row">
          <div class="row-main">
            <div class="row-title">${esc(r.name)} — ${esc(r.laegevagtLabel)}</div>
            <div class="row-meta">Uden for egen læges åbningstid</div>
            <div class="source-note">Kilde: Forberedt på kriser (2026), s. 21</div>
          </div>
          <a class="btn btn-small mono" href="tel:${esc(r.laegevagtTel)}">${esc(r.laegevagtNumber)}</a>
        </li>
      `).join("")
    : `
        <li class="list-row">
          <div class="row-main">
            <div class="row-title">${esc(region.name)} — ${esc(region.laegevagtLabel)}</div>
            <div class="row-meta">Uden for egen læges åbningstid</div>
            <div class="source-note">Kilde: Forberedt på kriser (2026), s. 21</div>
          </div>
          <a class="btn btn-primary btn-small mono" href="tel:${esc(region.laegevagtTel)}">${esc(region.laegevagtNumber)}</a>
        </li>
      `;

  mainEl.innerHTML = `
    <section class="section">
      <div class="section-head">
        <h1>Nødinfo og kontakter</h1>
      </div>
      <div class="field">
        <label for="region-select">Vælg region (viser lokal lægevagt og DR P4-frekvens)</label>
        <div class="btn-row">
          <select id="region-select" class="select" style="flex:1 1 200px">
            ${REGIONS.map((r) => `<option value="${esc(r.id)}" ${r.id === region.id ? "selected" : ""}>${esc(r.name)}</option>`).join("")}
          </select>
          <button type="button" class="btn btn-small" id="btn-geo-region">Foreslå fra placering</button>
        </div>
      </div>
      <div class="segmented" role="group" aria-label="Visningsomfang">
        <button type="button" class="seg-btn ${!showAll ? "active" : ""}" id="btn-view-region">Valgt region</button>
        <button type="button" class="seg-btn ${showAll ? "active" : ""}" id="btn-view-all">Hele landet</button>
      </div>
    </section>

    <section class="section">
      <h2>Faste nødnumre</h2>
      <ul class="list">
        ${NATIONAL_NUMBERS.map((n) => `
          <li class="list-row">
            <div class="row-main">
              <div class="row-title">${esc(n.name)}</div>
              <div class="row-meta">${esc(n.desc)}</div>
              <div class="source-note">Kilde: ${esc(n.source)}</div>
            </div>
            <a class="btn ${n.id === "112" ? "btn-danger" : ""} btn-small mono" href="tel:${esc(n.tel)}">${esc(n.number)}</a>
          </li>
        `).join("")}
        ${regionalNumbersHtml}
      </ul>
    </section>

    <section class="section">
      <div class="section-head">
        <h2>Egne kontakter og mødested</h2>
        <button type="button" class="btn btn-small" id="btn-add-contact">Tilføj kontakt</button>
      </div>
      <div class="field">
        <label for="meeting-place">Aftalt mødested hvis mobilnettet er nede</label>
        <div class="btn-row">
          <input type="text" id="meeting-place" class="input" placeholder="Fx forældres adresse eller bestemt sted" value="${esc(settings.meetingPlace || "")}" style="flex:1 1 200px">
          <button type="button" class="btn btn-small" id="btn-save-meeting">Gem</button>
        </div>
      </div>
      ${contacts.length === 0
        ? '<p class="muted">Ingen egne kontakter gemt endnu (familie, nabo, egen læge).</p>'
        : `<ul class="list">
            ${contacts.map((c) => `
              <li class="list-row">
                <div class="row-main">
                  <div class="row-title">${esc(c.name)}</div>
                  <div class="row-meta">${esc(c.relation || "")} ${c.phone ? `— <span class="mono">${esc(c.phone)}</span>` : ""}</div>
                </div>
                <div class="row-actions">
                  ${c.phone ? `<a class="btn btn-primary btn-small" href="tel:${esc(c.phone.replace(/\s+/g, ""))}">Ring</a>` : ""}
                  <button type="button" class="btn btn-small" data-del-contact="${esc(c.id)}">Slet</button>
                </div>
              </li>
            `).join("")}
          </ul>`}
    </section>

    <section class="section">
      <div class="section-head">
        <h2>Officiel radio uden net (${showAll ? "Hele landet" : esc(region.shortName)})</h2>
      </div>
      <p style="margin-top:0">${esc(RADIO_INFO.summary)}</p>
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>P4-distrikt</th>
              <th>Sender</th>
              <th>P4 (FM)</th>
              <th>P1/P2</th>
              <th>Type</th>
            </tr>
          </thead>
          <tbody>
            ${fmRows.map((row) => `
              <tr>
                <td>${esc(row.district)}</td>
                <td>${esc(row.sender)}</td>
                <td class="p4-cell">${esc(row.p4)} MHz</td>
                <td class="mono">${row.p1p2 === "—" ? "—" : esc(row.p1p2) + " MHz"}</td>
                <td class="muted">${esc(row.type)}</td>
              </tr>
            `).join("")}
          </tbody>
        </table>
      </div>
      <div class="source-note">Kilde: ${esc(RADIO_INFO.source)}. <a href="${esc(RADIO_INFO.url)}" target="_blank" rel="noopener">dr.dk/radiofrekvenser</a></div>

      <h3 style="margin-top:16px">De tre fysiske sirenesignaler</h3>
      <ul class="list">
        ${RADIO_INFO.sirens.map((s) => `
          <li class="list-row">
            <div class="row-main">
              <div class="row-title">${esc(s.name)}</div>
              <div class="row-meta">Lyd: ${esc(s.sound)}</div>
              <div class="row-meta"><strong>Handling:</strong> ${esc(s.action)}</div>
            </div>
          </li>
        `).join("")}
      </ul>
      <div class="source-note">Kilde: ${esc(RADIO_INFO.sirenSource)}</div>
    </section>

    <section class="section">
      <h2>Beskyttelsesrum</h2>
      <p style="margin-top:6px">${esc(SHELTER_INFO.summary)}</p>
      <p class="muted">${esc(SHELTER_INFO.localNote)}</p>
      <ul class="list">
        ${SHELTER_INFO.links.map((l) => `
          <li class="list-row">
            <a href="${esc(l.url)}" target="_blank" rel="noopener">${esc(l.label)}</a>
          </li>
        `).join("")}
      </ul>
      <div class="source-note">Kilde: ${esc(SHELTER_INFO.source)}</div>
    </section>
  `;

  document.getElementById("region-select").addEventListener("change", async (e) => {
    await saveSettings({ ...ui.state.settings, region: e.target.value });
    await reloadState();
    showToast("Region opdateret.");
  });

  document.getElementById("btn-view-region").addEventListener("click", () => {
    ui.contactsViewMode = "region";
    renderKontakter();
  });

  document.getElementById("btn-view-all").addEventListener("click", () => {
    ui.contactsViewMode = "hele_landet";
    renderKontakter();
  });

  document.getElementById("btn-geo-region").addEventListener("click", () => {
    if (!navigator.geolocation) {
      showToast("Placering understøttes ikke i denne browser.");
      return;
    }
    showToast("Henter placering...");
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const nearest = findNearestRegion(pos.coords.latitude, pos.coords.longitude);
        await saveSettings({ ...ui.state.settings, region: nearest.id });
        await reloadState();
        showToast(`Foreslået region: ${nearest.name}`);
      },
      () => showToast("Kunne ikke hente placering. Vælg region manuelt i listen."),
      { timeout: 6000, maximumAge: 600000 }
    );
  });

  document.getElementById("btn-save-meeting").addEventListener("click", async () => {
    const val = document.getElementById("meeting-place").value.trim();
    await saveSettings({ ...ui.state.settings, meetingPlace: val });
    await reloadState(false);
    showToast("Mødested gemt lokalt.");
  });

  document.getElementById("btn-add-contact").addEventListener("click", openContactModal);

  mainEl.querySelectorAll("[data-del-contact]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      await deleteContact(btn.dataset.delContact);
      await reloadState();
    });
  });
}

// ============================================================
// TAB 5: INDKØB
// ============================================================
function renderIndkoeb() {
  const { settings, inventory, manualChecks, shoppingExtra, shoppingChecked } = ui.state;
  const list = buildShoppingList(inventory, manualChecks, shoppingExtra, settings, settings.targetDays)
    .map((item) => ({
      ...item,
      checked: item.sourceType === "gap" || item.sourceType === "expired"
        ? Boolean(shoppingChecked[item.id])
        : Boolean(item.checked),
    }));

  const doneCount = list.filter((i) => i.checked).length;

  mainEl.innerHTML = `
    <section class="section">
      <div class="section-head">
        <h1>Indkøbsliste</h1>
        <span class="mono muted">${doneCount}/${list.length} afkrydset</span>
      </div>
      <p class="muted" style="margin-top:0">Bygges automatisk ud fra mangler på tjeklisten, udløbne varer og varer markeret som brugt.</p>
      <form id="shop-add-form" class="btn-row" style="margin-bottom:12px">
        <input type="text" id="shop-new-input" class="input" placeholder="Tilføj eget punkt til indkøbslisten..." style="flex:1 1 200px" required>
        <button type="submit" class="btn btn-primary">Tilføj</button>
      </form>
      ${list.length === 0
        ? '<p class="status-ok">Indkøbslisten er tom — du mangler ingen punkter lige nu.</p>'
        : `<ul class="list">
            ${list.map((item) => `
              <li class="list-row">
                <button type="button" class="chk-btn" data-shop-toggle="${esc(item.id)}" data-shop-type="${esc(item.sourceType)}" aria-label="Afkryds ${esc(item.title)}">
                  <span class="chk-box ${item.checked ? "checked" : ""}">
                    ${item.checked ? '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3"><polyline points="20 6 9 17 4 12"></polyline></svg>' : ""}
                  </span>
                </button>
                <div class="row-main">
                  <div class="row-title" style="${item.checked ? "text-decoration:line-through;color:var(--muted)" : ""}">${esc(item.title)}</div>
                  <div class="row-meta">${esc(item.reason)}</div>
                </div>
                <div class="row-actions">
                  ${item.sourceType === "manual" || item.sourceType === "used"
                    ? `<button type="button" class="btn btn-small" data-shop-del="${esc(item.id)}">Fjern</button>`
                    : `<button type="button" class="btn btn-small" data-shop-add-stock="${esc(item.checklistId)}">På lager</button>`}
                </div>
              </li>
            `).join("")}
          </ul>`}
    </section>
  `;

  document.getElementById("shop-add-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const input = document.getElementById("shop-new-input");
    const title = input.value.trim();
    if (!title) return;
    await putShoppingExtra({
      id: "manual:" + uid(),
      sourceType: "manual",
      title,
      reason: "Tilføjet manuelt",
      checked: false,
    });
    await reloadState();
  });

  mainEl.querySelectorAll("[data-shop-toggle]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.shopToggle;
      const type = btn.dataset.shopType;
      if (type === "gap" || type === "expired") {
        const next = { ...ui.state.shoppingChecked };
        next[id] = !next[id];
        if (!next[id]) delete next[id];
        await saveShoppingChecked(next);
      } else {
        const extra = ui.state.shoppingExtra.find((x) => x.id === id);
        if (extra) await putShoppingExtra({ ...extra, checked: !extra.checked });
      }
      await reloadState();
    });
  });

  mainEl.querySelectorAll("[data-shop-del]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      await deleteShoppingExtra(btn.dataset.shopDel);
      await reloadState();
    });
  });

  mainEl.querySelectorAll("[data-shop-add-stock]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const entry = CHECKLIST_ITEMS.find((c) => c.id === btn.dataset.shopAddStock);
      openItemModal({
        category: entry?.category || "mad",
        checklistId: entry?.id || "",
        unit: entry?.kind === "water" ? "L" : (entry?.kind === "food" ? "kcal" : "stk"),
        amount: entry?.kind === "water" ? 1.5 : 1,
      });
    });
  });
}

// ============================================================
// MODALS: SCANNER, ITEM, CONTACT, SETTINGS/BACKUP, MONTHLY CHECK
// ============================================================
function openScannerModal() {
  openModal("Scan stregkode", `
    <div id="scanner-viewport" class="scanner-box"></div>
    <p id="scanner-status" class="muted" style="margin-top:0">Klargør kamera...</p>
    <form id="manual-barcode-form" class="field">
      <label for="manual-barcode-input">Eller indtast stregkode manuelt</label>
      <div class="btn-row">
        <input type="text" id="manual-barcode-input" class="input mono" placeholder="Fx 5701234567890" style="flex:1 1 180px">
        <button type="submit" class="btn btn-primary">Slå op</button>
      </div>
    </form>
  `, (body) => {
    const viewport = body.querySelector("#scanner-viewport");
    const statusEl = body.querySelector("#scanner-status");
    const handleCode = async (code) => {
      const clean = String(code || "").trim();
      if (!clean) return;
      statusEl.textContent = `Stregkode fundet: ${clean}. Slår op...`;
      // 1. Tjek lokalt kartotek først (virker 100 % offline)
      const local = await getBarcodeEntry(clean);
      if (local) {
        showToast("Fundet i dit lokale stregkodekartotek.");
        openItemModal({
          barcode: clean,
          name: local.name,
          category: local.category || "mad",
          checklistId: local.checklistId || "mad_lager",
          amount: local.amount || 1,
          unit: local.unit || "stk",
          photo: local.photo || "",
          count: 1,
        });
        return;
      }
      // 2. Prøv Open Food Facts hvis online
      const remote = await lookupOpenFoodFacts(clean);
      if (remote && remote.name) {
        showToast("Produkt hentet fra Open Food Facts.");
        openItemModal({
          barcode: clean,
          name: remote.name,
          category: remote.category,
          checklistId: remote.checklistId,
          amount: remote.amount,
          unit: remote.unit,
          photo: remote.photo || "",
          count: 1,
        });
      } else {
        showToast(navigator.onLine ? "Ikke fundet i Open Food Facts — skriv navn én gang, så huskes den." : "Offline — skriv navn én gang, så huskes stregkoden lokalt.");
        openItemModal({
          barcode: clean,
          category: "mad",
          checklistId: "mad_lager",
          unit: "kcal",
          amount: 500,
          count: 1,
        });
      }
    };

    const scanner = new CameraBarcodeScanner(viewport, handleCode, (msg) => {
      statusEl.textContent = msg;
    });
    ui.activeScanner = scanner;
    scanner.start();

    body.querySelector("#manual-barcode-form").addEventListener("submit", (e) => {
      e.preventDefault();
      scanner.stop();
      handleCode(body.querySelector("#manual-barcode-input").value);
    });
  });
}

function openItemModal(initial = {}) {
  const isEdit = Boolean(initial.id);
  const activeCategories = CATEGORIES.filter((c) => !c.petsOnly || ui.state.settings.hasPets);
  const initCat = initial.category || "mad";
  let photoData = initial.photo || "";

  openModal(isEdit ? "Rediger vare" : "Tilføj vare til lager", `
    <form id="item-form">
      ${initial.barcode ? `<div class="field"><label>Stregkode</label><div class="mono muted">${esc(initial.barcode)}</div></div>` : ""}
      <div class="field">
        <label for="f-name">Varenavn</label>
        <input type="text" id="f-name" class="input" required value="${esc(initial.name || "")}" placeholder="Fx Makrel i tomat, Kildevand 1,5 L, Lommelygte">
      </div>
      <div class="field-grid">
        <div class="field">
          <label for="f-cat">Kategori</label>
          <select id="f-cat" class="select">
            ${activeCategories.map((c) => `<option value="${esc(c.id)}" ${c.id === initCat ? "selected" : ""}>${esc(c.name)}</option>`).join("")}
          </select>
        </div>
        <div class="field">
          <label for="f-checklist">Dækker tjeklistepunkt</label>
          <select id="f-checklist" class="select">
            <option value="">Ingen fast kobling</option>
            ${CHECKLIST_ITEMS.filter((c) => !c.petsOnly || ui.state.settings.hasPets).map((c) => `
              <option value="${esc(c.id)}" ${c.id === initial.checklistId ? "selected" : ""}>${esc(c.title)}</option>
            `).join("")}
          </select>
        </div>
      </div>
      <div class="field-grid">
        <div class="field">
          <label for="f-count">Antal (stk.)</label>
          <input type="number" id="f-count" class="input mono" min="1" step="1" required value="${esc(initial.count ?? 1)}">
        </div>
        <div class="field">
          <label for="f-expiry">Udløbsdato (valgfri)</label>
          <input type="date" id="f-expiry" class="input mono" value="${esc(initial.expiryDate || "")}">
        </div>
      </div>
      <div class="field-grid">
        <div class="field">
          <label for="f-amount">Mængde pr. stk.</label>
          <input type="number" id="f-amount" class="input mono" min="0" step="any" required value="${esc(initial.amount ?? 1)}">
        </div>
        <div class="field">
          <label for="f-unit">Enhed</label>
          <select id="f-unit" class="select">
            <option value="stk" ${initial.unit === "stk" ? "selected" : ""}>stk.</option>
            <option value="L" ${initial.unit === "L" ? "selected" : ""}>Liter (L)</option>
            <option value="ml" ${initial.unit === "ml" ? "selected" : ""}>Milliliter (ml)</option>
            <option value="kcal" ${initial.unit === "kcal" ? "selected" : ""}>kcal (Skøn: 2.000/døgn)</option>
            <option value="doegn" ${initial.unit === "doegn" ? "selected" : ""}>Døgn mad</option>
            <option value="g" ${initial.unit === "g" ? "selected" : ""}>Gram (g)</option>
            <option value="kg" ${initial.unit === "kg" ? "selected" : ""}>Kilogram (kg)</option>
            <option value="kr" ${initial.unit === "kr" ? "selected" : ""}>Kroner (kr.)</option>
          </select>
        </div>
      </div>
      <div class="field">
        <label for="f-location">Placering (fx kælder, hylde 2)</label>
        <input type="text" id="f-location" class="input" value="${esc(initial.location || "")}" placeholder="Fx køkkenskab øverst">
      </div>
      <div class="field">
        <label for="f-photo">Foto (gemmes kun lokalt på enheden)</label>
        <input type="file" id="f-photo" class="input" accept="image/*" capture="environment">
        <div id="photo-preview-wrap">
          ${photoData ? `<img class="photo-preview" src="${esc(photoData)}" alt="Forhåndsvisning">` : ""}
        </div>
      </div>
      <div class="btn-row">
        <button type="submit" class="btn btn-primary" style="flex:1">Gem vare</button>
        ${isEdit ? '<button type="button" class="btn btn-danger" id="btn-del-item">Slet</button>' : ""}
      </div>
    </form>
  `, (body) => {
    body.querySelector("#f-photo").addEventListener("change", async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        photoData = await downscaleImageFile(file, 800, 0.78);
        body.querySelector("#photo-preview-wrap").innerHTML = `<img class="photo-preview" src="${esc(photoData)}" alt="Forhåndsvisning">`;
      } catch {
        showToast("Kunne ikke behandle billedet.");
      }
    });

    const delBtn = body.querySelector("#btn-del-item");
    if (delBtn) {
      delBtn.addEventListener("click", async () => {
        await deleteInventoryItem(initial.id);
        closeModal();
        showToast("Vare slettet.");
        await reloadState();
      });
    }

    body.querySelector("#item-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const item = {
        id: initial.id || uid(),
        barcode: initial.barcode || "",
        name: body.querySelector("#f-name").value.trim(),
        category: body.querySelector("#f-cat").value,
        checklistId: body.querySelector("#f-checklist").value,
        count: Math.max(1, Number(body.querySelector("#f-count").value) || 1),
        amount: Math.max(0, Number(body.querySelector("#f-amount").value) || 0),
        unit: body.querySelector("#f-unit").value,
        expiryDate: body.querySelector("#f-expiry").value || "",
        location: body.querySelector("#f-location").value.trim(),
        photo: photoData,
        updatedAt: new Date().toISOString(),
      };
      await putInventoryItem(item);
      if (item.barcode) {
        await putBarcodeEntry({
          barcode: item.barcode,
          name: item.name,
          category: item.category,
          checklistId: item.checklistId,
          amount: item.amount,
          unit: item.unit,
          photo: item.photo,
        });
      }
      closeModal();
      showToast(isEdit ? "Vare opdateret." : "Vare lagt på lager.");
      await reloadState();
    });
  });
}

function openContactModal() {
  openModal("Tilføj egen kontakt", `
    <form id="contact-form">
      <div class="field">
        <label for="c-name">Navn</label>
        <input type="text" id="c-name" class="input" required placeholder="Fx Mor, Nabo i 3. th., Egen læge">
      </div>
      <div class="field">
        <label for="c-rel">Relation</label>
        <input type="text" id="c-rel" class="input" placeholder="Fx Familie, Nabo, Læge">
      </div>
      <div class="field">
        <label for="c-phone">Telefonnummer</label>
        <input type="tel" id="c-phone" class="input mono" required placeholder="Fx 12 34 56 78">
      </div>
      <button type="submit" class="btn btn-primary btn-full">Gem kontakt lokalt</button>
    </form>
  `, (body) => {
    body.querySelector("#contact-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      await putContact({
        id: uid(),
        name: body.querySelector("#c-name").value.trim(),
        relation: body.querySelector("#c-rel").value.trim(),
        phone: body.querySelector("#c-phone").value.trim(),
      });
      closeModal();
      showToast("Kontakt gemt lokalt.");
      await reloadState();
    });
  });
}

function openSettingsModal() {
  const { settings } = ui.state;
  openModal("Indstillinger og backup", `
    <form id="settings-form">
      <div class="field">
        <label for="s-persons">Antal personer i husstanden</label>
        <input type="number" id="s-persons" class="input mono" min="1" max="20" value="${settings.persons}" required>
        <div class="source-note">Alle mængder (vand, mad, kontanter) genberegnes automatisk.</div>
      </div>
      <div class="field">
        <label for="s-region">Standardregion for lægevagt og DR P4</label>
        <select id="s-region" class="select">
          ${REGIONS.map((r) => `<option value="${esc(r.id)}" ${r.id === settings.region ? "selected" : ""}>${esc(r.name)}</option>`).join("")}
        </select>
      </div>
      <div class="field">
        <label style="display:flex;align-items:center;gap:10px;min-height:44px;cursor:pointer">
          <input type="checkbox" id="s-pets" ${settings.hasPets ? "checked" : ""} style="width:20px;height:20px">
          <span>Husstanden har kæledyr (viser punkter til dyr)</span>
        </label>
      </div>
      <button type="submit" class="btn btn-primary btn-full">Gem indstillinger</button>
    </form>

    <div class="phase-block" style="margin-top:16px">
      <h3>Månedligt tjek</h3>
      <p class="muted">Sidst gennemført: <span class="mono">${esc(settings.lastMonthlyCheck || "Ikke udført endnu")}</span></p>
      <button type="button" class="btn btn-full" id="btn-run-monthly">Åbn månedlig gennemgang nu</button>
    </div>

    <div class="phase-block">
      <h3>Sikkerhedskopi (JSON)</h3>
      <p class="muted">Alle data og fotos gemmes kun lokalt på din enhed. Gem en backup-fil, hvis du skifter telefon.</p>
      <div class="btn-row">
        <button type="button" class="btn" id="btn-export-backup">Eksportér backup</button>
        <label class="btn" style="cursor:pointer">
          Importér backup
          <input type="file" id="input-import-backup" accept="application/json,.json" hidden>
        </label>
      </div>
      <div class="source-note" style="margin-top:10px">Beredskab v${APP_VERSION}. Baseret på "Forberedt på kriser" (Styrelsen for Samfundssikkerhed, 2026).</div>
    </div>
  `, (body) => {
    body.querySelector("#settings-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      await saveSettings({
        ...ui.state.settings,
        persons: Math.max(1, Number(body.querySelector("#s-persons").value) || 1),
        region: body.querySelector("#s-region").value,
        hasPets: body.querySelector("#s-pets").checked,
      });
      closeModal();
      showToast("Indstillinger gemt.");
      await reloadState();
    });

    body.querySelector("#btn-run-monthly").addEventListener("click", () => {
      openMonthlyCheckModal();
    });

    body.querySelector("#btn-export-backup").addEventListener("click", async () => {
      const data = await exportBackup();
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `beredskab-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      showToast("Backup-fil hentet.");
    });

    body.querySelector("#input-import-backup").addEventListener("change", async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        const text = await file.text();
        await importBackup(JSON.parse(text));
        closeModal();
        showToast("Backup importeret.");
        await reloadState();
      } catch (err) {
        showToast(err.message || "Kunne ikke importere backup-filen.");
      }
    });
  });
}

function openMonthlyCheckModal() {
  const { settings, inventory, manualChecks } = ui.state;
  const evalRes = evaluateChecklist(inventory, manualChecks, settings, settings.targetDays);
  const expiry = getExpiryWatch(inventory, new Date(), 30);

  openModal("Månedligt beredskabstjek", `
    <p style="margin-top:0">Ny måned — brug et minut på at gennemgå dit lager, så vand, mad og batterier er klar.</p>
    <div class="phase-block">
      <h3>1. Udløbne eller snart udløbne varer</h3>
      ${expiry.expired.length + expiry.expiringSoon.length === 0
        ? '<p class="status-ok">Ingen varer udløber inden for 30 dage.</p>'
        : `<ul class="phase-list">
            ${expiry.expired.map((i) => `<li class="status-gap">${esc(i.name)} — udløbet ${esc(i.expiryDate)}</li>`).join("")}
            ${expiry.expiringSoon.map((i) => `<li class="status-warn">${esc(i.name)} — udløber om ${i.daysLeft} dage</li>`).join("")}
          </ul>`}
    </div>
    <div class="phase-block">
      <h3>2. Største mangler (${settings.targetDays} døgn)</h3>
      ${evalRes.topGaps.length === 0
        ? '<p class="status-ok">Alle punkter er dækket.</p>'
        : `<ul class="phase-list">
            ${evalRes.topGaps.map((g) => `<li>${esc(g.title)} (${esc(g.statusText)})</li>`).join("")}
          </ul>`}
    </div>
    <div class="phase-block">
      <h3>3. Hurtig kontrol</h3>
      <ul class="phase-list">
        <li>Er powerbanks opladet, og virker lommelygte og FM-radio?</li>
        <li>Stemmer antal på lageret stadig med det, du har stående?</li>
      </ul>
    </div>
    <div class="btn-row" style="margin-top:12px">
      <button type="button" class="btn btn-primary btn-full" id="btn-confirm-monthly">Markér månedstjek udført</button>
    </div>
  `, (body) => {
    body.querySelector("#btn-confirm-monthly").addEventListener("click", async () => {
      const today = new Date().toISOString().slice(0, 10);
      await saveSettings({ ...ui.state.settings, lastMonthlyCheck: today });
      closeModal();
      showToast("Månedligt tjek registreret.");
      await reloadState();
    });
  });
}

// ============================================================
// INIT
// ============================================================
function bindShellEvents() {
  document.getElementById("btn-days-3").addEventListener("click", async () => {
    await saveSettings({ ...ui.state.settings, targetDays: 3 });
    await reloadState();
  });
  document.getElementById("btn-days-7").addEventListener("click", async () => {
    await saveSettings({ ...ui.state.settings, targetDays: 7 });
    await reloadState();
  });
  document.getElementById("btn-open-settings").addEventListener("click", openSettingsModal);
  document.getElementById("modal-close").addEventListener("click", closeModal);
  modalBackdrop.addEventListener("click", (e) => {
    if (e.target === modalBackdrop) closeModal();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !modalBackdrop.hidden) closeModal();
  });
  for (const btn of document.querySelectorAll(".tab-btn")) {
    btn.addEventListener("click", () => {
      ui.tab = btn.dataset.tab;
      render();
      window.scrollTo({ top: 0, behavior: "instant" });
    });
  }
  window.addEventListener("online", updateOnlineBadge);
  window.addEventListener("offline", updateOnlineBadge);
}

async function registerServiceWorker() {
  if ("serviceWorker" in navigator) {
    try {
      await navigator.serviceWorker.register("./sw.js", { scope: "./" });
    } catch {
      // Service worker registrering kan fejle i visse lokale miljøer
    }
  }
}

async function init() {
  bindShellEvents();
  updateOnlineBadge();
  await reloadState(true);
  registerServiceWorker();

  // Vis månedligt tjek ved første åbning i ny måned (hvis brugeren allerede har oprettet mindst 1 vare eller tidligere tjek)
  if (isMonthlyCheckDue(ui.state.settings.lastMonthlyCheck) && (ui.state.inventory.length > 0 || ui.state.settings.lastMonthlyCheck)) {
    openMonthlyCheckModal();
  }
}

init();
