// Beredt (v2) — Offline krise-beredskabsapp
import {
  APP_VERSION,
  REGIONS,
  DR_FM_TABLE,
  CATEGORIES,
  CHECKLIST_ITEMS,
  NATIONAL_NUMBERS,
  RADIO_INFO,
  SHELTER_INFO,
  ACTION_PLANS,
} from "./data.js";
import {
  computeStockTotals,
  getRegionById,
  normalizeRegionId,
  getRegionEmergencyInfo,
  findNearestRegion,
  evaluateChecklist,
  getNextStep,
  getForraadAreas,
  getExpiryWatch,
  buildShoppingList,
  isMonthlyCheckDue,
  formatDa,
  formatShortDateDa,
  FOOD_GROUPS,
  classifyStockItem,
  isWaterProduct,
  suggestStockPlacement,
  getStockGroup,
  getSoonExpiring,
  buildPlanCards,
  renderPlanDetail,
  getFoodStock,
  getGroupedFoodStock,
  computeNutritionTotals,
  MACROS,
  nutrientNumber,
  storedMacros,
  productFilterId,
  knownBarcodeProduct,
  kcalFromOFF,
  hasKcal,
  itemKcal,
  estimateItemKcal,
  isDrinkingWater,
  nutritionSummary,
  expiryMark,
  getRenewalList,
  sortByExpiry,
  migrateItemNutrition,
} from "./logic.js";
import {
  getAllState,
  saveSettings,
  putInventoryItem,
  deleteInventoryItem,
  getBarcodeEntry,
  putBarcodeEntry,
  putContact,
  deleteContact,
  saveManualChecks,
  saveShoppingChecked,
  putShoppingExtra,
  deleteShoppingExtra,
  exportBackup,
  importBackup,
  setKv,
} from "./db.js";
import {
  downscaleImageFile,
  fetchImageAsDataUrl,
  lookupOpenFoodFacts,
  fetchImageAsDataUrl as fetchPhoto,
  CameraBarcodeScanner,
} from "./scanner.js";

const ui = {
  tab: "hjem",
  activePlanId: ACTION_PLANS[0].id,
  contactsViewMode: "region",
  regionMenuOpen: false,
  stockSection: "alt",
  stockQuery: "",
  searchOpen: false,
  openEquipAreas: [],
  crisisView: "oversigt",
  moreView: "oversigt",
  foodGroup: "alle",
  planStep: {},
  highlightId: "",
  state: null,
  activeScanner: null,
  toastTimer: null,
};

const mainEl = document.getElementById("app-main");
const modalRoot = document.getElementById("modal-root");
const toastEl = document.getElementById("toast");
const offlineBanner = document.getElementById("offline-banner");
const regionLayer = document.getElementById("region-layer");
const regionBackdrop = document.getElementById("region-backdrop");
const regionMenuEl = document.getElementById("region-menu");

function esc(str) {
  return String(str ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function uid() {
  if (typeof crypto !== "undefined" && crypto.randomUUID) return crypto.randomUUID();
  return "id-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8);
}

function showToast(msg) {
  if (ui.toastTimer) clearTimeout(ui.toastTimer);
  toastEl.textContent = msg;
  toastEl.hidden = false;
  ui.toastTimer = setTimeout(() => {
    toastEl.hidden = true;
  }, 1800);
}

function updateOnlineBadge() {
  offlineBanner.hidden = navigator.onLine;
}

function updateTabbar() {
  document.querySelectorAll(".glass-tabbar .t").forEach((btn) => {
    const active = btn.dataset.tab === ui.tab;
    btn.classList.toggle("on", active);
    if (active) btn.setAttribute("aria-current", "page");
    else btn.removeAttribute("aria-current");
  });
}

async function reloadState(renderAfter = true) {
  ui.state = await getAllState();
  ui.state.settings.region = normalizeRegionId(ui.state.settings.region);
  if (renderAfter) render();
}

// ============================================================
// NAVIGATION MELLEM UNDERSIDER
// ============================================================
const nav = {
  ready: false,
  stack: [],
  hist: [],
  seq: 0,
  scheduled: false,
  traversal: false,
  restoring: false,
  modal: null,
  closedModals: false,
  session: String(Date.now()) + Math.random().toString(36).slice(2),
};

function navPage() {
  const p = { tab: ui.tab, sub: "" };
  if (ui.tab === "planer" && ui.crisisView === "plan") p.sub = "plan:" + ui.activePlanId;
  else if (ui.tab === "planer" && ui.crisisView === "udstyr") p.sub = "udstyr";
  else if (ui.tab === "mere" && ui.moreView !== "oversigt") p.sub = ui.moreView;
  else if (ui.tab === "forraad" && ui.stockSection !== "alt") p.sub = ui.stockSection;
  return p;
}

function samePage(a, b) {
  return Boolean(a && b && a.tab === b.tab && a.sub === b.sub);
}

function topNav() {
  return nav.stack[nav.stack.length - 1];
}

function newNavEntry(page, modal = null) {
  return { id: ++nav.seq, page: { ...page }, modal, scroll: 0 };
}

function navHistoryState(i) {
  return { beredt: nav.session, index: i, id: nav.stack[i].id };
}

function scheduleNav() {
  if (!nav.ready || nav.restoring || nav.scheduled) return;
  nav.scheduled = true;
  queueMicrotask(() => {
    nav.scheduled = false;
    syncNav();
  });
}

function syncNav() {
  if (!nav.ready || nav.restoring) return;
  const page = navPage();

  if (nav.closedModals) {
    nav.closedModals = false;
    while (nav.stack.length > 1 && topNav().modal) nav.stack.pop();
  }

  const top = topNav();
  if (nav.modal) {
    if (top.modal === nav.modal) {
      top.page = { ...page };
    } else if (top.modal && samePage(top.page, page) &&
      (top.modal.key === nav.modal.key || top.modal.key === "Scan vare")) {
      top.modal = nav.modal;
    } else {
      nav.stack.push(newNavEntry(page, nav.modal));
    }
    syncHistory();
    return;
  }

  if (!top.modal && samePage(top.page, page)) {
    syncHistory();
    return;
  }

  const prev = nav.stack[nav.stack.length - 2];
  if (prev && !prev.modal && samePage(prev.page, page)) {
    nav.stack.pop();
  } else if (!top.modal && top.page.tab === "forraad" && page.tab === "forraad" && top.page.sub && page.sub) {
    // Kategorierne i Forråd er sideordnede; Tilbage fører til Alt.
    top.page = { ...page };
  } else {
    nav.stack.push(newNavEntry(page));
  }
  syncHistory();
}

function syncHistory() {
  if (!nav.ready || nav.traversal) return;
  let common = 0;
  while (common < nav.stack.length && common < nav.hist.length && nav.stack[common].id === nav.hist[common]) common++;

  if (common < nav.hist.length) {
    const delta = (common - 1) - (nav.hist.length - 1);
    nav.hist = nav.hist.slice(0, common);
    nav.traversal = true;
    history.go(delta);
    return;
  }
  for (let i = common; i < nav.stack.length; i++) {
    history.pushState(navHistoryState(i), "");
    nav.hist.push(nav.stack[i].id);
  }
}

function clearModal() {
  if (ui.activeScanner) {
    try { ui.activeScanner.stop().catch(() => {}); } catch (_) {}
    ui.activeScanner = null;
  }
  modalRoot.hidden = true;
  modalRoot.innerHTML = "";
  nav.modal = null;
}

function restoreNav(entry) {
  nav.restoring = true;
  if (ui.regionMenuOpen) closeRegionMenu();
  clearModal();
  nav.closedModals = false;
  const p = entry.page;
  ui.tab = p.tab;
  if (p.tab === "planer") {
    if (p.sub.startsWith("plan:")) {
      ui.crisisView = "plan";
      ui.activePlanId = p.sub.slice(5);
    } else if (p.sub === "udstyr") ui.crisisView = "udstyr";
    else ui.crisisView = "oversigt";
  } else if (p.tab === "mere") {
    ui.moreView = p.sub || "oversigt";
  } else if (p.tab === "forraad") {
    ui.stockSection = "alt";
  }
  render();
  if (entry.modal) {
    nav.modal = entry.modal;
    modalRoot.appendChild(entry.modal.node);
    modalRoot.hidden = false;
    bindModalClose(entry.modal.node);
  }
  nav.restoring = false;
  const scroll = entry.modal
    ? (nav.stack.slice().reverse().find((e) => !e.modal)?.scroll || 0)
    : entry.scroll;
  window.scrollTo(0, scroll || 0);
}

function goBack() {
  syncNav();
  if (ui.regionMenuOpen) {
    closeRegionMenu();
    return;
  }
  if (nav.traversal || nav.backRequested) return;
  if (nav.stack.length > 1) {
    nav.backRequested = true;
    history.back();
    return;
  }
  const p = navPage();
  if (nav.modal) {
    closeModal();
  } else if (p.sub) {
    if (p.tab === "planer") ui.crisisView = "oversigt";
    if (p.tab === "mere") ui.moreView = "oversigt";
    if (p.tab === "forraad") { ui.stockSection = "alt"; ui.foodGroup = "alle"; }
    nav.stack[0].page = navPage();
    render();
  }
}

function backButtonHtml(closeModalButton = false) {
  return `<button type="button" class="back-btn" data-app-back ${closeModalButton ? 'id="btn-modal-close"' : ""}><svg class="back-arrow" width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M12.5 4.5 7 10l5.5 5.5" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg><span>Tilbage</span></button>`;
}

function subpageHead(title, right = "") {
  return `<header class="page-head subpage-head">${backButtonHtml()}<div class="subpage-title"><h1 class="page-title">${esc(title)}</h1>${right}</div></header>`;
}

function bindModalClose(card) {
  const closeBtn = card.querySelector("#btn-modal-close");
  if (closeBtn) closeBtn.onclick = () => goBack();
}

function initNavigation() {
  nav.stack = [newNavEntry(navPage())];
  nav.hist = [nav.stack[0].id];
  history.replaceState(navHistoryState(0), "");
  try { history.scrollRestoration = "manual"; } catch (_) {}
  nav.ready = true;

  window.addEventListener("scroll", () => {
    if (!nav.ready || nav.restoring || nav.modal) return;
    const t = topNav();
    if (t && !t.modal && samePage(t.page, navPage()) && !nav.scheduled) t.scroll = window.scrollY;
  }, { passive: true });

  window.addEventListener("popstate", (e) => {
    if (nav.traversal) {
      nav.traversal = false;
      syncNav();
      syncHistory();
      return;
    }
    nav.backRequested = false;
    syncNav();
    if (nav.traversal) return;

    const st = e.state;
    const current = nav.stack.length - 1;
    if (st && st.beredt === nav.session && Number.isInteger(st.index)) {
      const idx = st.index;
      if (idx >= 0 && idx < current && nav.stack[idx]?.id === st.id) {
        nav.stack = nav.stack.slice(0, idx + 1);
        nav.hist = nav.hist.slice(0, idx + 1);
        restoreNav(topNav());
        return;
      }
      if (idx === current && nav.stack[idx]?.id === st.id) return;
      // Fremad-knappen genåbner ikke gamle formularer.
      const delta = current - idx;
      if (delta !== 0) {
        nav.traversal = true;
        history.go(delta);
      }
    }
  });

  document.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-app-back]");
    if (!btn || btn.id === "btn-modal-close") return;
    goBack();
  });

  let start = null;

  document.addEventListener("touchstart", (e) => {
    if (e.touches.length !== 1) { start = null; return; }
    const t = e.touches[0];
    const canBack = nav.stack.length > 1;
    const target = e.target instanceof Element ? e.target : null;
    const field = target?.closest("input, select, textarea, .glass-tabbar");
    if (!canBack || t.clientX > 24 || field) { start = null; return; }
    start = { x: t.clientX, y: t.clientY, time: Date.now() };
  }, { passive: true });

  document.addEventListener("touchmove", (e) => {
    if (!start) return;
    if (e.touches.length !== 1) { start = null; return; }
    const t = e.touches[0];
    const dx = t.clientX - start.x;
    const dy = t.clientY - start.y;
    if (dx > 10 && dx > Math.abs(dy) && e.cancelable) e.preventDefault();
    else if (Math.abs(dy) > 20 && Math.abs(dy) > Math.abs(dx)) start = null;
  }, { passive: false });

  document.addEventListener("touchend", (e) => {
    if (!start) return;
    const t = e.changedTouches[0];
    const s = start;
    start = null;
    if (!t) return;
    const dx = t.clientX - s.x;
    const dy = t.clientY - s.y;
    if (dx >= 70 && dx > Math.abs(dy) * 1.5 && Date.now() - s.time < 1200) {
      if (e.cancelable) e.preventDefault();

      goBack();
    }
  }, { passive: false });
  document.addEventListener("touchcancel", () => { start = null; }, { passive: true });

}

// ============================================================
// MODAL HELPERS
// ============================================================
function closeModal() {
  const wasOpen = Boolean(nav.modal);
  clearModal();
  if (wasOpen) {
    nav.closedModals = true;
    scheduleNav();
  }
}

function openModal(title, html, onMount, key = title) {
  if (nav.closedModals) syncNav();
  clearModal();
  modalRoot.innerHTML = `
    <div class="modal-card" role="dialog" aria-modal="true" aria-label="${esc(title)}">
      <div class="modal-head">
        ${backButtonHtml(true)}
        <h2>${esc(title)}</h2>
      </div>
      <div class="modal-body" id="modal-body">${html}</div>
    </div>
  `;
  modalRoot.hidden = false;
  nav.closedModals = false;
  const card = modalRoot.querySelector(".modal-card");
  nav.modal = { key, node: card };
  modalRoot.onclick = (e) => {
    if (e.target === modalRoot) goBack();
  };
  bindModalClose(card);
  const body = modalRoot.querySelector("#modal-body");
  if (onMount) onMount(body);
  syncNav();
  card.querySelector("#btn-modal-close")?.focus({ preventScroll: true });
}

// ============================================================
// REGION PICKER POPOVER (FRONT-END)
// ============================================================
function openRegionMenu() {
  const currentId = normalizeRegionId(ui.state?.settings?.region);
  regionMenuEl.innerHTML = `
    <div class="mh">Vælg region</div>
    ${REGIONS.map((r) => `
      <button type="button" class="mrow ${r.id === currentId ? "on" : ""}" role="menuitemradio" aria-checked="${r.id === currentId}" data-pick-region="${esc(r.id)}">
        <span>${esc(r.shortName)}</span>
        ${r.id === currentId ? '<span class="v">Valgt</span>' : ""}
      </button>
    `).join("")}
  `;
  regionLayer.hidden = false;
  ui.regionMenuOpen = true;
  const trigger = document.getElementById("btn-region-picker");
  if (trigger) trigger.setAttribute("aria-expanded", "true");

  regionMenuEl.querySelectorAll("[data-pick-region]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const picked = normalizeRegionId(btn.dataset.pickRegion);
      closeRegionMenu();
      if (picked !== ui.state.settings.region) {
        await saveSettings({ ...ui.state.settings, region: picked });
        await reloadState();
        const r = getRegionById(picked);
        showToast(`Region ændret til ${r.shortName}`);
      }
    });
  });

  const activeBtn = regionMenuEl.querySelector(".mrow.on") || regionMenuEl.querySelector(".mrow");
  if (activeBtn) activeBtn.focus();
}

function closeRegionMenu() {
  regionLayer.hidden = true;
  ui.regionMenuOpen = false;
  const trigger = document.getElementById("btn-region-picker");
  if (trigger) {
    trigger.setAttribute("aria-expanded", "false");
    trigger.focus();
  }
}

// ============================================================
// MAIN RENDER DISPATCH
// ============================================================
function render() {
  if (!ui.state) return;
  updateTabbar();
  if (ui.tab === "hjem") renderHjem();
  else if (ui.tab === "forraad") renderForraad();
  else if (ui.tab === "planer") renderPlaner();
  else if (ui.tab === "kontakter") renderKontakter();
  else if (ui.tab === "mere") renderMere();
  mainEl.dataset.view = ui.tab;
  scheduleNav();
}

// ============================================================
// TAB 1: HJEM
// ============================================================
function renderHjem() {
  const { settings, inventory, manualChecks } = ui.state;
  const days = settings.targetDays;
  const evaluation = evaluateChecklist(inventory, manualChecks, settings, days);
  const nextStep = getNextStep(inventory, manualChecks, settings, days);
  const expiry = getExpiryWatch(inventory, new Date(), 30);
  const urgentItems = [...expiry.expired, ...expiry.expiringSoon];
  const emInfo = getRegionEmergencyInfo(settings.region);
  const region = emInfo.region;

  const nextHtml = nextStep
    ? `
      <section class="glass h-next" aria-label="Næste skridt">
        <div class="lbl">Næste skridt</div>
        <h2 class="h-ttl">${esc(nextStep.actionTitle)}</h2>
        <p class="h-why">${esc(nextStep.reason)}</p>
        <div class="h-actions">
          <button type="button" class="btn-w" id="btn-next-shop">Tilføj til indkøb</button>
          <button type="button" class="txt-btn" id="btn-next-done">Markér som klaret</button>
        </div>
      </section>
    `
    : `
      <section class="glass h-next" aria-label="Status">
        <div class="lbl">Klar</div>
        <h2 class="h-ttl">Alt er på plads</h2>
        <p class="h-why">Du dækker alle punkter til ${days} døgn.</p>
        <div class="h-actions">
          <button type="button" class="btn-w" id="btn-go-forraad">Se forråd</button>
        </div>
      </section>
    `;

  const renewal = getRenewalList(inventory, new Date());
  const hasterHtml = renewal.total > 0
    ? `
      <section class="glass haster" aria-label="Skal fornyes">
        <div class="haster-top">
          <span class="lbl">Skal fornyes</span>
        </div>
        ${renewal.items.map((item) => `
            <button type="button" class="hrow ${item.daysLeft < 0 ? "expired" : ""}" data-open-item="${esc(item.id)}">
              <span class="k">${esc(item.name || "Uden navn")}</span>
              <span class="v">${esc(item.renewalText)}</span>
            </button>`).join("")}
        ${renewal.hasMore ? '<button type="button" class="hrow renewal-all" id="btn-renewal-all"><span class="k">Se alle</span><span class="v">' + renewal.total + ' varer</span></button>' : ""}
      </section>
    `
    : "";

  mainEl.innerHTML = `
    <div class="hjem-wrap">
      <div class="region-wrap">
        <button type="button" class="region-btn" id="btn-region-picker" aria-haspopup="menu" aria-expanded="${ui.regionMenuOpen}">
          <span>${esc(region.shortName)}</span>
          <span class="chev" aria-hidden="true">▾</span>
        </button>
      </div>

      <header class="hero">
        <div class="kicker">Beredt</div>
        <div class="big" aria-label="${evaluation.readinessScore} procent klar">${evaluation.readinessScore}<small>%</small></div>
        <div class="cap">Klar til ${days} døgn</div>
      </header>

      ${nextHtml}
      ${hasterHtml}

      <section class="glass nod" aria-label="Hvis det sker og nødinfo">
        <div class="nod-top"><span class="lbl">Hvis det sker</span></div>
        <button type="button" class="btn-primary" id="btn-go-planer">Se handleplaner</button>
        <div class="nod-head">
          <span class="lbl">Nødinfo</span>
        </div>
        <a class="nrow em" href="tel:112" aria-label="Ring 112 Akut hjælp">
          <span class="k">Akut hjælp</span>
          <span class="n">112</span>
        </a>
        <a class="nrow" href="tel:114" aria-label="Ring 114 Politi ikke akut">
          <span class="k">Politi, ikke akut</span>
          <span class="n">114</span>
        </a>
        <a class="nrow" href="tel:${esc(emInfo.doctorTel)}" aria-label="Ring ${esc(emInfo.doctorLabel)} ${esc(emInfo.doctorNumber)}">
          <span class="k">${esc(emInfo.doctorLabel)}</span>
          <span class="n">${esc(emInfo.doctorNumber)}</span>
        </a>
        <button type="button" class="nrow" id="btn-go-radio" aria-label="${esc(emInfo.radioLabel)} ${esc(emInfo.radioFreq)}, se alle frekvenser">
          <span class="k">${esc(emInfo.radioLabel)}</span>
          <span class="n">${esc(emInfo.radioFreq)}</span>
        </button>
      </section>
    </div>
  `;

  document.getElementById("btn-region-picker").addEventListener("click", () => {
    if (ui.regionMenuOpen) closeRegionMenu();
    else openRegionMenu();
  });

  const btnNextShop = document.getElementById("btn-next-shop");
  if (btnNextShop && nextStep) {
    btnNextShop.addEventListener("click", async () => {
      const exists = (ui.state.shoppingExtra || []).some((e) => e.checklistId === nextStep.id);
      if (!exists) {
        await putShoppingExtra({
          id: "extra:" + uid(),
          sourceType: "manual",
          checklistId: nextStep.id,
          category: nextStep.category,
          title: nextStep.actionTitle,
          reason: nextStep.reason,
          checked: false,
        });
        await reloadState(false);
      }
      showToast(`"${nextStep.actionTitle}" ligger på indkøbslisten.`);
    });
  }

  const btnNextDone = document.getElementById("btn-next-done");
  if (btnNextDone && nextStep) {
    btnNextDone.addEventListener("click", async () => {
      const updated = { ...(ui.state.manualChecks || {}), [nextStep.id]: true };
      await saveManualChecks(updated);
      await reloadState();
      showToast(`"${nextStep.actionTitle}" markeret som klaret.`);
    });
  }

  const btnRenewalAll = document.getElementById("btn-renewal-all");
  if (btnRenewalAll) {
    btnRenewalAll.addEventListener("click", () => {
      ui.tab = "forraad";
      ui.foodGroup = "alle";
      ui.stockQuery = "";
      ui.searchOpen = false;
      window.scrollTo({ top: 0 });
      render();
    });
  }

  const btnGoForraad = document.getElementById("btn-go-forraad");
  if (btnGoForraad) {
    btnGoForraad.addEventListener("click", () => {
      ui.tab = "forraad";
      render();
    });
  }

  mainEl.querySelectorAll("[data-open-item]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const item = ui.state.inventory.find((i) => i.id === btn.dataset.openItem);
      if (item) openItemModal(item);
    });
  });

  document.getElementById("btn-go-planer").addEventListener("click", () => {
    ui.tab = "planer";
    ui.crisisView = "oversigt";
    window.scrollTo({ top: 0 });
    render();
  });

  document.getElementById("btn-go-radio").addEventListener("click", () => {
    ui.tab = "mere";
    ui.moreView = "radio";
    render();
    window.scrollTo({ top: 0 });
  });
}

// ============================================================
// TAB 2: FORRÅD — det du HAR på lager
// ============================================================
function itemMeta(it) {
  const parts = [`${formatDa(it.count)} stk.`];
  if (it.amount && !(Number(it.amount) === 1 && (it.unit === "stk" || !it.unit))) {
    parts.push(`${formatDa(it.amount)} ${it.unit === "doegn" ? "døgn" : it.unit === "stk" ? "stk." : it.unit}`);
  }
  if (parts.length === 2) return formatDa(it.count) + " × " + parts[1];
  return parts[0];
}

function expiryLabel(it, now = new Date()) {
  if (!it.expiryDate) return { text: "Ingen dato", cls: "none" };
  const d = daysUntil(it.expiryDate, now);
  if (d !== null && d < 0) return { text: "Udløbet " + formatShortDateDa(it.expiryDate), cls: "expired" };
  if (d !== null && d <= 30) return { text: formatShortDateDa(it.expiryDate), cls: "soon" };
  return { text: formatShortDateDa(it.expiryDate), cls: "" };
}

function daysUntil(iso, now = new Date()) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ""));
  if (!m) return null;
  const exp = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((exp - today) / 86400000);
}

function stockRow(it, opts = {}) {
  const exp = expiryLabel(it);
  const mark = expiryMark(it);
  const meta = itemMeta(it);
  return `
    <li class="srow ${ui.highlightId === it.id ? "fresh" : ""}" data-item-row="${esc(it.id)}">
      <button type="button" class="srow-btn" data-edit-item="${esc(it.id)}" aria-label="Redigér ${esc(it.name || "Uden navn")}, ${esc(meta)}${it.expiryDate ? ", " + esc(exp.text) : ""}">
        <span class="srow-main">
          <span class="srow-name">${esc(it.name || "Uden navn")}</span>
          <span class="srow-meta tnum">${esc(meta)}</span>
        </span>
        ${it.expiryDate ? `<span class="srow-exp tnum ${mark.cls}">${esc(opts.pantry && mark.text ? mark.text + " " + String(it.expiryDate).slice(0, 4) : mark.text)}</span>` : ""}
      </button>
    </li>`;
}

function countLabel(n) {
  return n === 1 ? "1 vare" : n + " varer";
}

function bindStockRows(root) {
  root.querySelectorAll("[data-edit-item]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const item = ui.state.inventory.find((i) => i.id === btn.dataset.editItem);
      if (item) openItemModal(item);
    });
  });
}

function daysOneDecimal(value) {
  return (Number(value) || 0).toLocaleString("da-DK", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
}

function nutritionNumber(value) {
  if (value === null || value === undefined || value === "") return "—";
  return Number(value).toLocaleString("da-DK", { maximumFractionDigits: 1 });
}

function stockResultsHtml() {
  const view = getGroupedFoodStock(ui.state.inventory);
  return view.groups.map((g) => `
    <section class="pantry-group" data-pantry-group="${esc(g.id)}" aria-label="${esc(g.name)}">
      <h2><span>${esc(g.name)}</span><span class="tnum">${esc(countLabel(g.items.length))}</span></h2>
      <ul class="slist">${g.items.map((it) => stockRow(it, { pantry: true })).join("")}</ul>
    </section>`).join("");
}

function openNutritionDetails(kind) {
  const { settings, inventory } = ui.state;
  const days = Number(settings.targetDays) === 7 ? 7 : 3;
  const totals = computeStockTotals(inventory, settings, days);
  const persons = Math.max(1, Number(settings.persons) || 1);
  const people = persons === 1 ? "1 person" : nutritionNumber(persons) + " personer";
  if (kind === "vand") {
    const waterDays = totals.waterLiters / (persons * 3);
    openModal("Væske", `
      <div class="nutrition-detail">
        <p class="nutrition-detail-main"><strong class="tnum">${esc(nutritionNumber(totals.waterLiters))}</strong> liter i alt</p>
        <p>Mål: ${esc(nutritionNumber(totals.waterTargetL))} liter til ${esc(days)} døgn for ${esc(people)}.</p>
        <p>Rækker til ${esc(daysOneDecimal(waterDays))} døgn ved 3 L pr. person pr. døgn.</p>
        <p class="nutrition-note">Udløbne varer tæller ikke med.</p>
      </div>`);
    return;
  }
  const n = computeNutritionTotals(inventory, settings, days);
  const val = (key) => n[key] === null ? "—" : nutritionNumber(n[key]) + " g";
  openModal("Mad", `
    <div class="nutrition-detail">
      <p class="nutrition-detail-main"><strong class="tnum">${esc(nutritionNumber(n.foodDays))}</strong> døgn</p>
      <p>For ${esc(people)}. Målet er ${esc(days)} døgn.</p>
      <dl class="nutrition-totals tnum">
        <div><dt>Energi</dt><dd>${esc(nutritionNumber(n.kcal))} kcal${n.estimated ? ' <small>skøn</small>' : ""}</dd></div>
        <div><dt>Protein</dt><dd>${esc(val("proteinPerUnit"))}</dd></div>
        <div><dt>Fedt</dt><dd>${esc(val("fatPerUnit"))}</dd></div>
        <div><dt>Kulhydrat</dt><dd>${esc(val("carbsPerUnit"))}</dd></div>
      </dl>
      ${n.partial ? '<p class="nutrition-note">Nogle varer mangler oplysninger om protein, fedt eller kulhydrat. Summerne omfatter kun kendte værdier.</p>' : ""}
      <p class="nutrition-note">Udløbne varer tæller ikke med.</p>
    </div>`);
}

function renderForraad() {
  scheduleNav();
  const { settings, inventory } = ui.state;
  ui.foodGroup = "alle";
  ui.stockQuery = "";
  ui.searchOpen = false;
  const view = getGroupedFoodStock(inventory);
  const days = Number(settings.targetDays) === 7 ? 7 : 3;
  const totals = computeStockTotals(inventory, settings, days);
  const scan = '<button type="button" class="btn-w scan-big pantry-scan" id="btn-scan-vare">Scan vare</button>';

  mainEl.innerHTML = `
    <div class="stock pantry">
      <header class="page-head">
        <h1 class="page-title">Forråd</h1>
        <button type="button" class="txt-btn pantry-shop" id="btn-open-indkoeb">Indkøbsliste</button>
      </header>
      ${view.total ? `
        <section class="glass pantry-status" aria-label="Mad og væske i alt">
          <button type="button" data-nutrition-detail="mad" aria-label="Mad ${esc(daysOneDecimal(totals.foodDays))} af ${esc(days)} døgn. Se næring">
            <span class="pantry-label">Mad</span>
            <span class="pantry-value"><strong class="tnum">${esc(daysOneDecimal(totals.foodDays))}</strong><span>af ${esc(days)} døgn</span></span>
          </button>
          <button type="button" data-nutrition-detail="vand" aria-label="Væske ${esc(daysOneDecimal(totals.waterLiters / (Math.max(1, Number(settings.persons) || 1) * 3)))} af ${esc(days)} døgn. Se væske">
            <span class="pantry-label">Væske</span>
            <span class="pantry-value"><strong class="tnum">${esc(daysOneDecimal(totals.waterLiters / (Math.max(1, Number(settings.persons) || 1) * 3)))}</strong><span>af ${esc(days)} døgn</span></span>
          </button>
        </section>
        ${scan}
        <div id="stock-results">${stockResultsHtml()}</div>`
      : `
        <div id="stock-results"><p class="pantry-empty">Ingen mad eller drikke på lager.</p></div>
        ${scan}`}
    </div>`;

  bindStockRows(mainEl);
  document.getElementById("btn-scan-vare").addEventListener("click", openScannerModal);
  document.getElementById("btn-open-indkoeb").addEventListener("click", openShoppingModal);
  mainEl.querySelectorAll("[data-nutrition-detail]").forEach((btn) => {
    btn.addEventListener("click", () => openNutritionDetails(btn.dataset.nutritionDetail));
  });
}


function equipmentRows() {
  const { settings, inventory, manualChecks } = ui.state;
  const areas = getForraadAreas(inventory, manualChecks, settings, settings.targetDays);
  const cooking = areas.filter((a) => a.id === "mad").flatMap((a) => a.rows).filter((r) => r.kind === "item");
  const result = areas.filter((a) => !["mad", "vand"].includes(a.id));
  if (cooking.length) result.push({ id: "udstyr_mad", name: "Madlavning", rows: cooking, done: cooking.filter((r) => r.covered).length, total: cooking.length });
  return result;
}

function renderEquipment() {
  const areas = equipmentRows();
  const rows = areas.flatMap((a) => a.rows);
  const equipment = sortByExpiry((ui.state.inventory || []).filter((it) => (Number(it.count) || 0) > 0 && classifyStockItem(it).section === "udstyr"));

  mainEl.innerHTML = `
    <div class="stack">
      ${subpageHead("Udstyr og medicin")}
      <section class="glass card-pad" aria-label="Tjekliste">
        ${areas.map((area) => `
          <details class="links-more equip-area" data-equip-area="${esc(area.id)}" ${ui.openEquipAreas.includes(area.id) ? "open" : ""}>
            <summary><span>${esc(area.name)}</span><span class="equip-count tnum">${area.done} af ${area.total}</span></summary>
            <ul class="g-list">
              ${area.rows.map((row) => `
                <li class="g-row">
                  <label class="check-row equip-check">
                    <input type="checkbox" data-toggle-check="${esc(row.id)}" ${row.covered ? "checked" : ""} ${row.autoCovered && !row.isManual ? "disabled" : ""}>
                    <span class="g-main">
                      <span class="g-ttl">${esc(row.title)}</span>
                      <span class="g-sub equip-status">${esc(row.statusText)}</span>
                    </span>
                  </label>
                </li>`).join("")}
            </ul>
          </details>`).join("")}
      </section>

      <section class="glass" aria-label="Dit udstyr og din medicin">
        <div class="equip-items-head">
          <h2>Dit udstyr og din medicin</h2>
          <button type="button" class="txt-btn" id="btn-add-equipment">Tilføj</button>
        </div>
        ${equipment.length
          ? `<ul class="slist equip-items">${equipment.map((it) => stockRow(it)).join("")}</ul>`
          : '<p class="empty equip-empty">Intet udstyr eller medicin registreret.</p>'}
      </section>
    </div>`;

  bindStockRows(mainEl);
  mainEl.querySelectorAll("[data-equip-area]").forEach((d) => {
    d.addEventListener("toggle", () => {
      const id = d.dataset.equipArea;
      ui.openEquipAreas = ui.openEquipAreas.filter((x) => x !== id);
      if (d.open) ui.openEquipAreas.push(id);
    });
  });
  mainEl.querySelectorAll("[data-toggle-check]").forEach((cb) => {
    cb.addEventListener("change", async () => {
      const id = cb.dataset.toggleCheck;
      const next = { ...(ui.state.manualChecks || {}), [id]: cb.checked };
      await saveManualChecks(next);
      await reloadState();
    });
  });
  document.getElementById("btn-add-equipment").addEventListener("click", () => {
    openItemModal({ category: "stroem", stockSection: "udstyr" });
  });
}

function equipmentStatus() {
  const rows = equipmentRows().flatMap((a) => a.rows);
  return rows.filter((r) => r.covered).length + " af " + rows.length;
}

function openAreaModal(areaId) {
  if (areaId === "mad" || areaId === "vand") {
    ui.stockSection = "alt";
    ui.foodGroup = areaId === "vand" ? "drikke" : "alle";
    ui.stockQuery = "";
    ui.searchOpen = false;
    ui.tab = "forraad";
    window.scrollTo({ top: 0 });
    render();
    return;
  }
  ui.openEquipAreas = [areaId];
  ui.tab = "planer";
  ui.crisisView = "udstyr";
  window.scrollTo({ top: 0 });
  render();
}

async function handleMarkUsed(itemId) {
  const item = ui.state.inventory.find((i) => i.id === itemId);
  if (!item) return;
  const nextCount = Math.max(0, (Number(item.count) || 1) - 1);
  if (nextCount === 0) {
    await deleteInventoryItem(item.id);
  } else {
    await putInventoryItem({ ...item, count: nextCount, updatedAt: new Date().toISOString() });
  }
  await putShoppingExtra({
    id: "used:" + uid(),
    sourceType: "used",
    checklistId: item.checklistId || "",
    category: item.category || "mad",
    title: item.name,
    reason: "Brugt fra lager",
    checked: false,
  });
  await reloadState();
  showToast(`"${item.name}" markeret som brugt og lagt på indkøbslisten.`);
}

function openShoppingModal() {
  const { settings, inventory, manualChecks, shoppingExtra, shoppingChecked } = ui.state;
  const list = buildShoppingList(inventory, manualChecks, shoppingExtra, settings, settings.targetDays).map((item) => ({
    ...item,
    isChecked: Boolean((shoppingChecked && shoppingChecked[item.id]) || item.checked),
  }));

  openModal("Indkøbsliste", `
    <form id="shop-add-form" class="btn-row">
      <input type="text" id="shop-new-input" class="input" placeholder="Tilføj vare til indkøb..." style="flex:1 1 180px" aria-label="Ny vare på indkøbslisten">
      <button type="submit" class="btn-w">Tilføj</button>
    </form>

    ${list.length === 0
      ? '<p class="g-sub">Indkøbslisten er tom.</p>'
      : `<ul class="g-list">
          ${list.map((item) => `
            <li class="g-row">
              <label class="check-row" style="flex:1">
                <input type="checkbox" data-shop-chk="${esc(item.id)}" ${item.isChecked ? "checked" : ""}>
                <span>
                  <span class="g-ttl" style="${item.isChecked ? "text-decoration:line-through;opacity:0.55" : ""}">${esc(item.title)}</span>
                </span>
              </label>
              <div class="g-actions">
                <button type="button" class="txt-btn" data-shop-to-inv="${esc(item.id)}">Til lager</button>
                ${item.sourceType !== "gap" && item.sourceType !== "expired"
                  ? `<button type="button" class="btn-glass btn-danger-txt" data-shop-del="${esc(item.id)}">Slet</button>`
                  : ""}
              </div>
            </li>
          `).join("")}
        </ul>`
    }
  `, (body) => {
    body.querySelector("#shop-add-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const input = body.querySelector("#shop-new-input");
      const val = input.value.trim();
      if (!val) return;
      await putShoppingExtra({
        id: "manual:" + uid(),
        sourceType: "manual",
        category: "mad",
        title: val,
        reason: "Tilføjet manuelt",
        checked: false,
      });
      await reloadState();
      openShoppingModal();
    });

    body.querySelectorAll("[data-shop-chk]").forEach((cb) => {
      cb.addEventListener("change", async () => {
        const id = cb.dataset.shopChk;
        const next = { ...(ui.state.shoppingChecked || {}), [id]: cb.checked };
        await saveShoppingChecked(next);
        await reloadState();
        openShoppingModal();
      });
    });

    body.querySelectorAll("[data-shop-del]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        await deleteShoppingExtra(btn.dataset.shopDel);
        await reloadState();
        openShoppingModal();
      });
    });

    body.querySelectorAll("[data-shop-to-inv]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const found = list.find((i) => i.id === btn.dataset.shopToInv);
        if (found) {
          openItemModal({
            name: found.title.replace(/^Erstat:\s*/, ""),
            category: found.category || "mad",
            checklistId: found.checklistId || "",
          });
        }
      });
    });
  });
}


// ============================================================
// TAB 3: PLANER
// ============================================================

function bindCrisisBack() {
  // Tilbage-knapper håndteres samlet af initNavigation().
}

function renderPlaner() {
  scheduleNav();
  if (ui.crisisView === "plan") {
    renderPlanCards();
    return;
  }
  if (ui.crisisView === "udstyr") {
    renderEquipment();
    return;
  }
  mainEl.innerHTML = `<div class="stack">
    <header class="page-head">
      <h1 class="page-title">Kriseplan</h1>
    </header>
    <section class="glass f-list" aria-label="Handleplaner">
      ${ACTION_PLANS.map((p) => `
        <button type="button" class="frow crisis-row" data-plan="${esc(p.id)}">
          <span class="g-main"><span class="crisis-title">${esc(p.title)}</span></span>
        </button>`).join("")}
    </section>
    <section class="glass f-list" aria-label="Udstyr og medicin">
      <button type="button" class="frow crisis-row" id="btn-open-equipment">
        <span class="g-main"><span class="crisis-title">Udstyr og medicin</span></span>
        <span class="v tnum">${equipmentStatus()}</span>
      </button>
    </section>
  </div>`;
  document.getElementById("btn-open-equipment").addEventListener("click", () => {
    ui.crisisView = "udstyr";
    ui.openEquipAreas = [];
    window.scrollTo({ top: 0 });
    renderPlaner();
  });
  mainEl.querySelectorAll("[data-plan]").forEach((btn) => {
    btn.addEventListener("click", () => {
      ui.activePlanId = btn.dataset.plan;
      ui.crisisView = "plan";
      window.scrollTo({ top: 0 });
      renderPlaner();
    });
  });
}

function sirenSectionHtml() {
  return `
      <section class="glass card-pad" id="sirener">
        <ul class="g-list siren-list">
          ${RADIO_INFO.sirens.map((s, i) => `
            <li class="siren-item">
              <div class="g-ttl">${esc(s.name)}</div>
              ${sirenGraphic(i)}
              <div class="g-sub" style="color:#FFFFFF;margin-top:4px">${esc(s.action)}</div>
            </li>`).join("")}
        </ul>
        <details class="links-more">
          <summary>Om signalerne</summary>
          <ul class="g-list">
            ${RADIO_INFO.sirens.map((s) => `
              <li class="g-row"><div class="g-main">
                <div class="g-ttl">${esc(s.name)}</div>
                <div class="g-sub">${esc(s.sound)}</div>
              </div></li>`).join("")}
          </ul>
          <div class="source-note">Kilde: ${esc(RADIO_INFO.sirenSource)}</div>
        </details>
      </section>`;
}

function shelterSectionHtml() {
  const shelters = ui.state.shelterPlaces || [];
  return `
      <div id="beskyttelsesrum" class="stack">
        <section class="glass card-pad">
          <div class="f-sum" style="margin:0">
            <span class="lbl">Mine steder</span>
            <button type="button" class="txt-btn" id="btn-add-shelter">Tilføj sted</button>
          </div>
          ${shelters.length === 0
            ? '<p class="g-sub">Ingen steder gemt endnu.</p>'
            : `<ul class="g-list">
                ${shelters.map((s) => `
                  <li class="list-plain">
                    <button type="button" class="frow" data-edit-shelter="${esc(s.id)}">
                      <span class="g-main">
                        <span class="g-ttl place-title">${esc(s.name)}</span>
                        ${s.address ? `<span class="g-sub place-sub">${esc(s.address)}</span>` : ""}
                      </span>
                    </button>
                  </li>`).join("")}
              </ul>`}
        </section>
        <section class="glass card-pad">
          <p class="guide-text">Ved luftalarm: søg dækning, hvis du ikke kan nå et beskyttelsesrum, og bliv der til der afvarsles.</p>
          <details class="links-more">
            <summary>Mere om beskyttelsesrum</summary>
            <ul class="g-list shelter-guide">
              <li class="g-row"><div class="g-main">Sikringsrum ligger typisk i kælderen under boligblokke opført mellem 1950 og 1994. Tjek BBR eller spørg ejer eller kommune.</div></li>
              <li class="g-row"><div class="g-main">Rummene er ikke klargjorte i fredstid. Hvis de skal bruges, informerer og skilter kommunen og det lokale redningsberedskab til nærmeste rum.</div></li>
              <li class="g-row"><div class="g-main">Der findes ingen samlet offentlig oversigt over beskyttelsesrum. Gemte steder virker også uden net.</div></li>
            </ul>
            <div class="source-note">Kilde: ${esc(SHELTER_INFO.source)}</div>
          </details>
          <details class="links-more">
            <summary>Links (kræver net)</summary>
            <ul class="g-list">
              ${SHELTER_INFO.links.map((l) => `
                <li class="g-row">
                  <a class="g-ttl" href="${esc(l.url)}" target="_blank" rel="noopener" style="text-decoration:underline;text-underline-offset:3px">${esc(l.label)}</a>
                </li>`).join("")}
            </ul>
          </details>
        </section>
      </div>`;
}

function bindShelterEvents() {
  document.getElementById("btn-add-shelter").addEventListener("click", () => openShelterModal());
  mainEl.querySelectorAll("[data-edit-shelter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const place = (ui.state.shelterPlaces || []).find((s) => s.id === btn.dataset.editShelter);
      if (place) openShelterModal(place);
    });
  });
}

function renderPlanCards() {
  const { settings, inventory, manualChecks } = ui.state;
  const region = getRegionById(settings.region);
  const evaluation = evaluateChecklist(inventory, manualChecks, settings, settings.targetDays);
  const plan = ACTION_PLANS.find((p) => p.id === ui.activePlanId) || ACTION_PLANS[0];
  const linkedRows = evaluation.rows.filter((r) => plan.linkedChecklistIds.includes(r.id));
  const cards = buildPlanCards(plan);
  const idx = Math.min(Math.max(0, ui.planStep[plan.id] || 0), cards.length - 1);
  const card = cards[idx];
  const checks = ui.state.planChecks || {};
  const stepCards = cards.filter((c) => c.kind === "step");
  const doneCount = stepCards.filter((c, i) => checks[`${plan.id}:${cards.indexOf(c)}`]).length;

  const body = card.kind === "step"
    ? `
      <div class="plan-phase-row">
        <span class="phase-label ${card.urgent ? "urgent" : ""}">${esc(card.phase)}</span>
        <span class="plan-step-count tnum">Trin ${esc(card.index)} af ${esc(card.total)}</span>
      </div>
      <h2 class="step-title">${esc(String(card.title).split("{RADIO}").join(region.primaryRadio || ""))}</h2>
      <div class="step-content">${renderPlanDetail(card, region.primaryRadio)}</div>
      <button type="button" class="check-step ${checks[`${plan.id}:${idx}`] ? "done" : ""}" id="btn-step-check" aria-pressed="${Boolean(checks[`${plan.id}:${idx}`])}">
        ${checks[`${plan.id}:${idx}`] ? "Klaret" : "Markér trin som klaret"}
      </button>`
    : `
      <div class="phase-label">Udstyr</div>
      <ul class="g-list">
        ${linkedRows.map((row) => `
          <li class="g-row plan-gear-row">
            <div class="g-main">
              <div class="plan-gear-title">${esc(row.title)}</div>
              <div class="plan-gear-status" style="color:${row.covered ? "var(--sage)" : "var(--warm)"}">${esc(row.statusText)}</div>
            </div>
            <button type="button" class="btn-glass" data-go-area="${esc(row.category)}">Se</button>
          </li>
        `).join("")}
      </ul>
      <details class="links-more"><summary>Kilde</summary><div class="source-note">${esc(plan.source)}</div></details>`;

  mainEl.innerHTML = `
    <div class="stack">
      ${subpageHead(plan.title)}

      <section class="glass card-pad action-card" aria-live="polite">
        ${body}
      </section>

      <div class="step-nav">
        <button type="button" class="btn-glass step-btn" id="btn-step-prev" ${idx === 0 ? "disabled" : ""}>Forrige</button>
        <span class="step-pos tnum">${doneCount ? `${doneCount} klaret` : ""}</span>
        <button type="button" class="btn-primary step-btn" id="btn-step-next" ${idx === cards.length - 1 ? "disabled" : ""}>Næste</button>
      </div>
      ${card.kind !== "udstyr" ? '<div class="sub-actions"><button type="button" class="txt-btn" id="btn-step-gear">Se udstyr til planen</button></div>' : ""}
    </div>
  `;

  bindCrisisBack();
  const go = (delta) => {
    ui.planStep[plan.id] = Math.min(Math.max(0, idx + delta), cards.length - 1);
    renderPlaner();
  };
  document.getElementById("btn-step-prev").addEventListener("click", () => go(-1));
  document.getElementById("btn-step-next").addEventListener("click", () => go(1));
  const gear = document.getElementById("btn-step-gear");
  if (gear) gear.addEventListener("click", () => {
    ui.planStep[plan.id] = cards.length - 1;
    renderPlaner();
  });
  const checkBtn = document.getElementById("btn-step-check");
  if (checkBtn) checkBtn.addEventListener("click", async () => {
    const key = `${plan.id}:${idx}`;
    const next = { ...(ui.state.planChecks || {}) };
    next[key] = !next[key];
    ui.state.planChecks = next;
    await setKv("planChecks", next);
    renderPlaner();
  });
  mainEl.querySelectorAll("[data-go-area]").forEach((btn) => {
    btn.addEventListener("click", () => openAreaModal(btn.dataset.goArea));
  });
}

// ============================================================
// TAB 4: KONTAKTER
// ============================================================
const SIREN_GRAPHICS = [
  {
    "h": 24.39,
    "d": "M 0 24.39 L 8.76 5.02 C 10.19 1.85 13.07 0 16.08 0.3 L 42.99 3.01 C 53.82 4.11 63.19 12.39 67.18 24.39 Z",
    "count": 4,
    "step": 84.276
  },
  {
    "h": 24.12,
    "d": "M 7.63 23.47 C 4.44 19.57 5.1 3.42 0 0 L 0 24.12 L 7.51 24.12 C 7.71 24.12 7.79 23.67 7.63 23.47 Z",
    "count": 40,
    "step": 8.0054
  },
  {
    "h": 24.11,
    "d": "M 291.6 0 L 16.41 0 C 6.03 0 3.34 19.57 0.16 23.47 C 0 23.67 0.08 24.11 0.28 24.11 L 320 24.11 C 320 24.11 310.89 0 291.6 0 Z"
  }
];

function sirenGraphic(kind) {
  // Signalmønstre gengivet efter "Forberedt på kriser", s. 15.
  const graphic = SIREN_GRAPHICS[kind] || SIREN_GRAPHICS[0];
  const count = graphic.count || 1;
  let shapes = "";
  for (let i = 0; i < count; i++) {
    const x = Number((i * (graphic.step || 0)).toFixed(2));
    shapes += `<path d="${graphic.d}" transform="translate(${x} 0)"/>`;
  }
  return `<svg class="siren-graf" viewBox="0 0 320 ${graphic.h}" role="img" aria-label="Signalmønster" focusable="false">
    <g fill="#F5A057">${shapes}</g>
  </svg>`;
}

function renderKontakter() {
  const { settings, contacts } = ui.state;
  const region = getRegionById(settings.region);
  const shortNames = { "112": "Akut hjælp", "114": "Politi, ikke akut", cyberhotline: "Cyberhotline" };

  mainEl.innerHTML = `
    <div class="stack">
      <header class="page-head">
        <h1 class="page-title">Kontakter</h1>
      </header>

      <section class="glass card-pad" aria-label="Nødnumre">
        <ul class="g-list list-first">
          ${NATIONAL_NUMBERS.map((n) => `
            <li class="g-row contact-row">
              <div class="g-main"><div class="g-ttl">${esc(shortNames[n.id] || n.name)}</div></div>
              <a class="call-chip ${n.id === "112" ? "em" : ""}" href="tel:${esc(n.tel)}" aria-label="Ring ${esc(n.name)} ${esc(n.number)}">${esc(n.number)}</a>
            </li>`).join("")}
          <li class="g-row contact-row">
            <div class="g-main"><div class="g-ttl">Lægevagt</div></div>
            <a class="call-chip" href="tel:${esc(region.laegevagtTel)}" aria-label="Ring ${esc(region.laegevagtLabel)} ${esc(region.laegevagtNumber)}">${esc(region.laegevagtNumber)}</a>
          </li>
        </ul>
        <details class="links-more">
          <summary>Hvornår ringer jeg hvorhen?</summary>
          <ul class="g-list">
            ${NATIONAL_NUMBERS.map((n) => `
              <li class="g-row"><div class="g-main">
                <div class="g-ttl">${esc(n.name)}</div>
                <div class="g-sub">${esc(n.desc)}</div>
              </div></li>`).join("")}
            <li class="g-row"><div class="g-main">
              <div class="g-ttl">${esc(region.laegevagtLabel)}</div>
              <div class="g-sub">Uden for egen læges åbningstid i ${esc(region.shortName)}</div>
            </div></li>
          </ul>
        </details>
      </section>

      <section class="glass card-pad">
        <div class="f-sum" style="margin:0">
          <span class="lbl">Egne kontakter</span>
          <button type="button" class="txt-btn" id="btn-add-contact">Tilføj</button>
        </div>
        ${contacts.length === 0
          ? ""
          : `<ul class="g-list">
              ${contacts.map((c) => `
                <li class="g-row contact-row">
                  <button type="button" class="g-main contact-name" data-own-contact="${esc(c.id)}" aria-label="Se kontakt ${esc(c.name)}">
                    <span class="g-ttl">${esc(c.name)}</span>
                  </button>
                  ${c.phone ? `<a class="call-chip" href="tel:${esc(c.phone.replace(/\s+/g, ""))}">${esc(c.phone)}</a>` : ""}
                </li>`).join("")}
            </ul>`}
      </section>

      <section class="glass card-pad">
        <details class="links-more flush">
          <summary class="meeting-summary">
            <span>Mødested</span>
            <span class="meeting-value">${esc(settings.meetingPlace || "Ikke angivet")}</span>
          </summary>
          <div class="field" style="margin-top:8px">
            <label for="meeting-place">Aftalt mødested uden mobilnet</label>
            <div class="btn-row">
              <input type="text" id="meeting-place" class="input" placeholder="Fx forældres adresse" value="${esc(settings.meetingPlace || "")}" style="flex:1 1 180px">
              <button type="button" class="btn-w" id="btn-save-meeting">Gem</button>
            </div>
          </div>
        </details>
      </section>
    </div>`;

  document.getElementById("btn-save-meeting").addEventListener("click", async () => {
    const val = document.getElementById("meeting-place").value.trim();
    await saveSettings({ ...ui.state.settings, meetingPlace: val });
    await reloadState();
    showToast("Mødested gemt lokalt.");
  });
  document.getElementById("btn-add-contact").addEventListener("click", openContactModal);
  mainEl.querySelectorAll("[data-own-contact]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const c = ui.state.contacts.find((x) => x.id === btn.dataset.ownContact);
      if (!c) return;
      openModal(c.name, `
        <div class="stack">
          ${c.relation ? `<p class="guide-text">${esc(c.relation)}</p>` : ""}
          ${c.phone ? `<a class="call-chip" href="tel:${esc(c.phone.replace(/\s+/g, ""))}">Ring ${esc(c.phone)}</a>` : ""}
          <button type="button" class="btn-glass btn-danger-txt" id="btn-delete-contact">Slet kontakt</button>
        </div>`, (body) => {
        body.querySelector("#btn-delete-contact").addEventListener("click", async () => {
          if (!window.confirm(`Slet "${c.name}"?`)) return;
          await deleteContact(c.id);
          closeModal();
          await reloadState();
          showToast("Kontakt slettet.");
        });
      }, "own-contact");
    });
  });
}

function renderMere() {
  const view = ui.moreView || "oversigt";
  if (view === "indstillinger") {
    openSettingsModal();
    return;
  }
  if (view === "oversigt") {
    const entries = [
      ["radio", "Nødradio"],
      ["sirener", "Varslingssirener"],
      ["beskyttelsesrum", "Beskyttelsesrum"],
      ["indstillinger", "Indstillinger og backup"],
    ];
    mainEl.innerHTML = `
      <div class="stack">
        <header class="page-head"><h1 class="page-title">Mere</h1></header>
        <section class="glass f-list" aria-label="Mere">
          ${entries.map(([id, title]) => `
            <button type="button" class="frow crisis-row" data-more="${id}">
              <span class="g-main"><span class="crisis-title">${title}</span></span>
            </button>`).join("")}
        </section>
      </div>`;
    mainEl.querySelectorAll("[data-more]").forEach((btn) => {
      btn.addEventListener("click", () => {
        ui.moreView = btn.dataset.more;
        window.scrollTo({ top: 0 });
        render();
      });
    });
    return;
  }

  const region = getRegionById(ui.state.settings.region);
  let content = "";
  let title = "";
  if (view === "radio") {
    title = "Nødradio";
    const fmRows = DR_FM_TABLE.filter((r) => r.regionId === region.id);
    content = `
      <section class="glass card-pad" id="radio-section">
        <div class="f-sum" style="margin:0">
          <span class="lbl">DR P4 FM</span>
          <button type="button" class="txt-btn" id="btn-region-picker" aria-haspopup="menu" aria-expanded="${ui.regionMenuOpen}">${esc(region.shortName)}</button>
        </div>
        <table class="fm-table">
          <thead><tr><th>Sender</th><th>P4 FM</th></tr></thead>
          <tbody>
            ${fmRows.map((row) => `
              <tr>
                <td>${esc(row.sender || row.district)}</td>
                <td><strong>${esc(row.p4)} MHz</strong></td>
              </tr>`).join("")}
          </tbody>
        </table>
        <details class="links-more">
          <summary>Om nødradio</summary>
          <p class="g-sub">${esc(RADIO_INFO.summary)}</p>
          <ul class="g-list">
            ${fmRows.map((row) => `<li class="g-row"><span>${esc(row.district)}</span><span class="g-sub">${esc(row.sender)}</span></li>`).join("")}
          </ul>
          <button type="button" class="txt-btn" id="btn-geo-region">Foreslå region fra placering</button>
          <div class="source-note">Kilde: ${esc(RADIO_INFO.source)}</div>
        </details>
      </section>`;
  } else if (view === "sirener") {
    title = "Varslingssirener";
    content = sirenSectionHtml();
  } else if (view === "beskyttelsesrum") {
    title = "Beskyttelsesrum";
    content = shelterSectionHtml();
  }
  mainEl.innerHTML = `<div class="stack">${subpageHead(title)}${content}</div>`;

  if (view === "beskyttelsesrum") bindShelterEvents();
  if (view === "radio") {
    document.getElementById("btn-region-picker").addEventListener("click", () => {
      if (ui.regionMenuOpen) closeRegionMenu();
      else openRegionMenu();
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
          showToast(`Region sat til ${nearest.shortName}`);
        },
        () => showToast("Kunne ikke hente placering."),
        { timeout: 6000, maximumAge: 600000 }
      );
    });
  }
}

function openShelterModal(existing = null) {
  openModal(existing ? "Redigér sted" : "Tilføj beskyttelsesrum", `
    <form id="shelter-form" class="stack">
      <div class="field">
        <label for="sh-name">Navn</label>
        <input type="text" id="sh-name" class="input" required placeholder="Fx kælderen i opgangen" value="${esc(existing?.name || "")}">
      </div>
      <div class="field">
        <label for="sh-address">Adresse</label>
        <input type="text" id="sh-address" class="input" placeholder="Fx Vestergade 12, kælder" value="${esc(existing?.address || "")}">
      </div>
      <div class="field">
        <label for="sh-note">Note</label>
        <input type="text" id="sh-note" class="input" placeholder="Fx nøgle hos viceværten" value="${esc(existing?.note || "")}">
      </div>
      <button type="submit" class="btn-primary">Gem sted</button>
      ${existing ? '<button type="button" class="btn-glass btn-danger-txt" id="btn-delete-shelter">Slet sted</button>' : ""}
    </form>
  `, (body) => {
    body.querySelector("#btn-delete-shelter")?.addEventListener("click", async () => {
      if (!window.confirm(`Slet "${existing.name}"?`)) return;
      const next = (ui.state.shelterPlaces || []).filter((s) => s.id !== existing.id);
      await setKv("shelterPlaces", next);
      closeModal();
      await reloadState();
      showToast("Sted slettet.");
    });
    body.querySelector("#shelter-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const place = {
        id: existing?.id || uid(),
        name: body.querySelector("#sh-name").value.trim(),
        address: body.querySelector("#sh-address").value.trim(),
        note: body.querySelector("#sh-note").value.trim(),
      };
      const list = [...(ui.state.shelterPlaces || [])];
      const i = list.findIndex((s) => s.id === place.id);
      if (i >= 0) list[i] = place;
      else list.push(place);
      await setKv("shelterPlaces", list);
      closeModal();
      await reloadState();
      showToast("Sted gemt lokalt.");
    });
  });
}

// ============================================================
// MODALS: SCANNER, ITEM, CONTACT, SETTINGS, MONTHLY CHECK
// ============================================================
function openScannerModal() {
  openModal("Scan vare", `
    <div id="scanner-reader" class="scanner-box"></div>
    <div id="scanner-status" class="g-sub" role="status">Starter kamera...</div>
    <form id="manual-barcode-form" class="btn-row">
      <input type="text" id="manual-barcode-input" class="input tnum" inputmode="numeric" placeholder="Indtast stregkode" aria-label="Stregkode" style="flex:1 1 160px">
      <button type="submit" class="btn-w">Fortsæt</button>
    </form>
    <button type="button" class="btn-glass" id="btn-scanner-manual">Skriv i stedet</button>
  `, (body) => {
    const statusEl = body.querySelector("#scanner-status");
    let handled = false;

    function handleBarcode(code) {
      if (handled) return;
      const clean = String(code || "").replace(/[^0-9A-Za-z]/g, "");
      if (!clean) return;
      handled = true;
      if (ui.activeScanner) {
        try { ui.activeScanner.stop(); } catch (_) {}
        ui.activeScanner = null;
      }
      // Vis formularen straks. Opslaget kører bagefter og udfylder felterne.
      openItemModal({ barcode: clean, fromScan: true });
    }

    body.querySelector("#manual-barcode-form").addEventListener("submit", (e) => {
      e.preventDefault();
      handleBarcode(body.querySelector("#manual-barcode-input").value);
    });
    body.querySelector("#btn-scanner-manual").addEventListener("click", () => {
      const f = ui.foodGroup;
      const groups = { konserves: "konserves", toervarer: "toervarer", friskt: "", snacks: "snacks", andet: "andet" };
      if (f === "drikke") openItemModal({ category: "mad", checklistId: "", stockSection: "drikke" });
      else openItemModal({ category: "mad", checklistId: "mad_lager", stockSection: "mad", foodGroup: groups[f] || "" });
      if (f === "friskt") document.querySelector("#f-group").value = "frugt";
    });

    const scanner = new CameraBarcodeScanner(
      body.querySelector("#scanner-reader"),
      (decoded) => handleBarcode(decoded),
      (msg) => { if (statusEl.isConnected) statusEl.textContent = msg; }
    );
    ui.activeScanner = scanner;
    scanner.start().catch(() => {
      if (statusEl.isConnected) statusEl.textContent = "Kameraet kunne ikke åbnes. Indtast stregkoden herunder.";
    });
  });
}

async function fillFromLookup(barcode, body, token) {
  const status = body.querySelector("#lookup-status");
  const nameEl = body.querySelector("#f-name");
  const setStatus = (t) => { if (status && status.isConnected) status.textContent = t; };

  const applyFound = (found, sourceLabel) => {
    if (ui.lookupToken !== token || !body.isConnected) return;
    const placement = suggestStockPlacement(found);
    if (nameEl && !nameEl.value.trim() && !nameEl.dataset.touched && found.name) nameEl.value = found.name;
    const catEl = body.querySelector("#f-cat");
    const checkEl = body.querySelector("#f-check");
    const secEl = body.querySelector("#f-section");
    const grpEl = body.querySelector("#f-group");
    if (!body.dataset.userPlaced) {
      if (catEl) catEl.value = placement.category;
      if (checkEl && placement.checklistId) checkEl.value = placement.checklistId;
      if (secEl) secEl.value = placement.stockSection;
      if (grpEl && placement.foodGroup) grpEl.value = placement.foodGroup;
      syncGroupVisibility(body);
    }
    const amountEl = body.querySelector("#f-amount");
    const unitEl = body.querySelector("#f-unit");
    if (amountEl && !amountEl.dataset.touched && found.amount) amountEl.value = found.amount;
    if (unitEl && !unitEl.dataset.touched && found.unit) unitEl.value = found.unit;
    body.dataset.offTags = JSON.stringify(found.categoriesTags || found.offTags || []);
    if (hasKcal(found)) {
      body.dataset.lookupKcal = String(found.kcalPerUnit);
      body.dataset.lookupSource = found.kcalSource || "OFF";
      if (found.unit) {
        body.dataset.lookupAmount = String(found.amount ?? "");
        body.dataset.lookupUnit = String(found.unit);
      }
    }
    if (found.packageMl) body.dataset.packageMl = String(found.packageMl);
    body.dataset.lookupMacros = JSON.stringify(storedMacros(found));
    body.dataset.lookupMacroAmount = String(found.amount ?? "");
    body.dataset.lookupMacroUnit = String(found.unit || "");
    body.dispatchEvent(new Event("nutritionchange"));
    setStatus(found.name ? `${sourceLabel}: ${found.name}` : `${sourceLabel}. Skriv selv navnet.`);
    if (found.imageUrl && !body.dataset.photo) {
      fetchPhoto(found.imageUrl).then((photo) => {
        if (!photo || ui.lookupToken !== token || !body.isConnected || body.dataset.photo) return;
        body.dataset.photo = photo;
        const prev = body.querySelector("#photo-preview");
        if (prev) prev.innerHTML = `<img class="item-thumb" src="${esc(photo)}" alt="Produktfoto">`;
      }).catch(() => {});
    } else if (found.photo && !body.dataset.photo) {
      body.dataset.photo = found.photo;
      const prev = body.querySelector("#photo-preview");
      if (prev) prev.innerHTML = `<img class="item-thumb" src="${esc(found.photo)}" alt="Produktfoto">`;
    }
  };

  let cached = null;
  try { cached = await getBarcodeEntry(barcode); } catch (_) {}
  const local = knownBarcodeProduct(barcode);
  if (cached && ((hasKcal(cached) && cached.macrosVersion === 1) || !navigator.onLine || classifyStockItem(cached).section === "udstyr")) {
    applyFound(cached, "Kendte varer");
    return;
  }
  if (cached) applyFound(cached, "Kendte varer");
  else if (local) applyFound(local, "Kendte varer");

  if (!navigator.onLine) {
    if (!cached && !local) setStatus("Offline. Udfyld selv navn og kategori.");
    return;
  }
  if (!cached && !local) setStatus("Finder produktet...");
  const found = await lookupOpenFoodFacts(barcode);
  if (found) {
    const placement = suggestStockPlacement(found);
    try {
      await putBarcodeEntry({
        ...(cached || {}),
        barcode,
        name: found.name || cached?.name || local?.name || "",
        category: placement.category,
        checklistId: placement.checklistId,
        stockSection: placement.stockSection,
        foodGroup: placement.foodGroup,
        offTags: found.categoriesTags || [],
        amount: found.amount,
        unit: found.unit,
        kcalPerUnit: hasKcal(found) ? found.kcalPerUnit : (local ? local.kcalPerUnit : null),
        kcalSource: hasKcal(found) ? "OFF" : (local ? local.kcalSource : null),
        ...storedMacros(found),
        macrosVersion: 1,
        packageMl: found.packageMl || null,
        cachedAt: new Date().toISOString(),
      });
    } catch (_) {}
  }
  if (ui.lookupToken !== token || !body.isConnected) return;
  if (found) {
    // Kategorier fra ældre cache kan mangle; brug gemte navne hvis OFF ikke har et navn.
    applyFound({ ...found, name: found.name || cached?.name || local?.name || "" }, "Fundet");
  } else if (!cached && !local) {
    setStatus("Produktet blev ikke fundet. Udfyld selv navn og kategori.");
  }
}

function formNutritionItem(body, initial) {
  const val = (id) => body.querySelector("#" + id)?.value ?? "";
  let offTags = initial.offTags || [];
  try { if (body.dataset.offTags) offTags = JSON.parse(body.dataset.offTags); } catch (_) {}
  const stockSection = val("f-section");
  let category = val("f-cat");
  let checklistId = val("f-check");
  const name = val("f-name").trim();
  let item = {
    ...initial,
    name,
    barcode: initial.barcode || "",
    stockSection,
    category,
    checklistId,
    foodGroup: stockSection === "mad" ? val("f-group") : "",
    offTags,
    count: Math.max(1, Number(val("f-count")) || 1),
    amount: Math.max(0, Number(val("f-amount")) || 0),
    unit: val("f-unit") || "stk",
  };
  if (body.dataset.packageMl) item.packageMl = Number(body.dataset.packageMl);
  if (stockSection === "drikke") {
    if (isWaterProduct(name, Array.isArray(offTags) ? offTags.join(" ") : offTags) || /^ *(vand|water|postevand|hanevand)( |$)/i.test(name)) {
      item.category = "vand";
      item.checklistId = "vand_drikkevand";
    } else if (category === "vand") {
      // Brugeren kan selv have valgt vand under Flere felter.
      if (!(category === "vand" && initial.category === "vand" && initial.name === name)) {
        item.category = "mad";
        if (checklistId === "vand_drikkevand") item.checklistId = "";
      }
    }
  }
  return item;
}

function updateMacroForm(body, initial, item) {
  const count = Math.max(1, Number(item.count) || 1);
  let lookup = null;
  try { if (body.dataset.lookupMacros) lookup = JSON.parse(body.dataset.lookupMacros); } catch (_) {}
  for (const m of MACROS) {
    const input = body.querySelector('[data-macro="' + m.key + '"]');
    if (!input) continue;
    if (!input.dataset.touched) {
      let value = null;
      let factor = 1;
      if (lookup) {
        value = nutrientNumber(lookup[m.key]);
        const old = Number(body.dataset.lookupMacroAmount);
        if (old > 0 && body.dataset.lookupMacroUnit === item.unit && item.amount !== old && ["g", "kg", "L", "ml"].includes(item.unit)) factor = item.amount / old;
      } else if (initial.id) {
        value = nutrientNumber(initial[m.key]);
        if (initial.amount > 0 && initial.unit === item.unit && item.amount !== initial.amount && ["g", "kg", "L", "ml"].includes(item.unit)) factor = item.amount / initial.amount;
      }
      input.value = value === null ? "" : String(Number((value * factor).toFixed(1)));
    }
  }
  const k = body.querySelector("#f-kcal");
  const kcal = nutrientNumber(k.value);
  body.querySelector("#f-kcal-total").textContent = kcal === null ? "—" : nutritionNumber(kcal * count);
  for (const m of MACROS) {
    const input = body.querySelector('[data-macro="' + m.key + '"]');
    const value = nutrientNumber(input.value);
    body.querySelector('[data-macro-total="' + m.key + '"]').textContent = value === null ? "—" : nutritionNumber(value * count);
  }
  body.querySelector("#f-nutrition-count").textContent = "I alt (" + nutritionNumber(count) + " stk.)";
}

function updateNutritionForm(body, initial) {
  const wrap = body.querySelector("#f-kcal-wrap");
  if (!wrap) return;
  const input = body.querySelector("#f-kcal");
  const sourceEl = body.querySelector("#f-kcal-source");
  const summary = body.querySelector("#f-kcal-summary");
  const item = formNutritionItem(body, initial);
  wrap.hidden = item.stockSection === "udstyr";
  if (wrap.hidden) return;

  if (!input.dataset.touched) {
    let kcal = null;
    let source = "skøn";
    if (isDrinkingWater(item)) {
      kcal = 0;
      source = "skøn";
    } else if (body.dataset.lookupKcal !== undefined) {
      kcal = Number(body.dataset.lookupKcal);
      source = body.dataset.lookupSource || "OFF";
      const oldAmount = Number(body.dataset.lookupAmount);
      if (oldAmount > 0 && body.dataset.lookupUnit === item.unit && item.amount !== oldAmount && ["g", "kg", "L", "ml"].includes(item.unit)) {
        kcal = Math.round(kcal * item.amount / oldAmount);
      }
    } else if (initial.id && hasKcal(initial) && !body.dataset.nutritionDirty) {
      kcal = Number(initial.kcalPerUnit);
      source = initial.kcalSource || "skøn";
    } else if (initial.id && hasKcal(initial) && initial.kcalSource !== "skøn") {
      kcal = Number(initial.kcalPerUnit);
      source = initial.kcalSource || "manuel";
      if (initial.amount > 0 && initial.unit === item.unit && item.amount !== initial.amount && ["g", "kg", "L", "ml"].includes(item.unit)) {
        kcal = Math.round(kcal * item.amount / initial.amount);
      }
    } else {
      const known = knownBarcodeProduct(item.barcode);
      if (known && item.stockSection === "drikke") kcal = known.kcalPerUnit;
      else kcal = estimateItemKcal(item);
      source = "skøn";
    }
    input.value = String(kcal ?? 0);
    input.dataset.source = source;
  }
  const source = input.dataset.source || "skøn";
  sourceEl.textContent = source === "OFF" ? "Open Food Facts" : source === "manuel" ? "Indtastet selv" : "Skøn";
  const raw = input.value.trim();
  const kcal = raw === "" ? estimateItemKcal(item) : Math.max(0, Number(raw) || 0);
  sourceEl.textContent = source === "OFF" ? "Open Food Facts" : source === "manuel" ? "Indtastet selv" : "skøn";
  summary.textContent = nutritionSummary({ ...item, kcalPerUnit: kcal });
  updateMacroForm(body, initial, item);
}

function syncGroupVisibility(body) {
  const secEl = body.querySelector("#f-section");
  const wrap = body.querySelector("#f-group-wrap");
  if (secEl && wrap) wrap.hidden = secEl.value !== "mad";
}

function openItemModal(initial = {}) {
  const isEdit = Boolean(initial.id);
  const categories = CATEGORIES.filter((c) => !c.petsOnly || ui.state.settings.hasPets);
  const activeChecklist = CHECKLIST_ITEMS.filter((c) => !c.petsOnly || ui.state.settings.hasPets);
  const placed = classifyStockItem(initial);
  const section = initial.stockSection || placed.section || "mad";
  const group = initial.foodGroup || placed.group || "";
  let photoData = initial.photo || null;
  const token = Symbol("lookup");
  ui.lookupToken = token;
  const fromScan = Boolean(initial.fromScan && !isEdit);

  openModal(isEdit ? "Redigér vare" : fromScan ? "Gem scannet vare" : "Tilføj vare", `
    <form id="item-form" class="stack" novalidate>
      ${isEdit ? `<div class="edit-actions">
        <span class="g-sub">Antal nu: ${esc(initial.count ?? 1)} stk.</span>
        <div class="btn-row">
          <button type="button" class="btn-glass" id="btn-item-used">Brugt</button>
          <button type="button" class="btn-glass btn-danger-txt" id="btn-item-del">Slet</button>
        </div>
      </div>` : ""}
      ${fromScan ? '<p class="g-sub" id="lookup-status" role="status">Finder produktet...</p>' : ""}
      <div class="field">
        <label for="f-expiry">Udløbsdato</label>
        <input type="date" id="f-expiry" class="input tnum" required value="${esc(initial.expiryDate || "")}">
        <label class="check-row small-check">
          <input type="checkbox" id="f-no-expiry" ${isEdit && !initial.expiryDate ? "checked" : ""}>
          <span>Ingen udløbsdato</span>
        </label>
      </div>
      <div class="field">
        <label for="f-name">Navn</label>
        <input type="text" id="f-name" class="input" placeholder="Fx Pepsi Max" value="${esc(initial.name || "")}">
      </div>
      <div class="field-grid">
        <div class="field">
          <label for="f-section">Lægges under</label>
          <select id="f-section" class="select">
            <option value="mad" ${section === "mad" ? "selected" : ""}>Mad</option>
            <option value="drikke" ${section === "drikke" ? "selected" : ""}>Drikke</option>
            <option value="udstyr" ${section === "udstyr" ? "selected" : ""}>Udstyr</option>
          </select>
        </div>
        <div class="field" id="f-group-wrap" ${section === "mad" ? "" : "hidden"}>
          <label for="f-group">Madkategori</label>
          <select id="f-group" class="select">
            <option value="">Vælg automatisk</option>
            ${FOOD_GROUPS.map((g) => `<option value="${g.id}" ${g.id === group ? "selected" : ""}>${esc(g.name)}</option>`).join("")}
          </select>
        </div>
      </div>
      <div class="field-grid">
        <div class="field">
          <label for="f-count">Antal (stk.)</label>
          <input type="number" id="f-count" class="input tnum" min="1" step="1" value="${esc(initial.count ?? 1)}">
        </div>
        <div class="field">
          <label for="f-amount">Mængde pr. stk.</label>
          <input type="number" id="f-amount" class="input tnum" min="0" step="any" value="${esc(initial.amount ?? 1)}">
        </div>
      </div>
      <div class="field-grid">
        <div class="field">
          <label for="f-unit">Enhed</label>
          <select id="f-unit" class="select">
            <option value="stk" ${initial.unit === "stk" || !initial.unit ? "selected" : ""}>stk.</option>
            <option value="L" ${initial.unit === "L" ? "selected" : ""}>Liter (L)</option>
            <option value="ml" ${initial.unit === "ml" ? "selected" : ""}>Milliliter (ml)</option>
            <option value="kcal" ${initial.unit === "kcal" ? "selected" : ""}>kcal (2.000/døgn)</option>
            <option value="doegn" ${initial.unit === "doegn" ? "selected" : ""}>Døgn mad</option>
            <option value="g" ${initial.unit === "g" ? "selected" : ""}>Gram (g)</option>
            <option value="kg" ${initial.unit === "kg" ? "selected" : ""}>Kilogram (kg)</option>
            <option value="kr" ${initial.unit === "kr" ? "selected" : ""}>Kroner (kr.)</option>
          </select>
        </div>
        <div class="field">
          <label for="f-location">Placering</label>
          <input type="text" id="f-location" class="input" placeholder="Fx kælder" value="${esc(initial.location || "")}">
        </div>
      </div>
      <div class="field nutrition-field" id="f-kcal-wrap" ${section === "udstyr" ? "hidden" : ""}>
        <div class="nutrition-heading"><span>Næring</span><span class="kcal-source" id="f-kcal-source"></span></div>
        <table class="nutrition-table tnum">
          <thead><tr><td></td><th scope="col">Pr. stk.</th><th scope="col" id="f-nutrition-count">I alt</th></tr></thead>
          <tbody>
            <tr><th scope="row"><label for="f-kcal">kcal</label></th><td><input type="number" id="f-kcal" class="input tnum" min="0" step="any" inputmode="decimal" placeholder="—"></td><td id="f-kcal-total"></td></tr>
            ${MACROS.map((m) => `<tr><th scope="row"><label for="f-${m.key}">${esc(m.label)} (g)</label></th><td><input type="number" id="f-${m.key}" data-macro="${m.key}" class="input tnum" min="0" step="any" inputmode="decimal" placeholder="—"></td><td data-macro-total="${m.key}"></td></tr>`).join("")}
          </tbody>
        </table>
        <p class="g-sub" id="f-kcal-summary" aria-live="polite"></p>
      </div>
      <details class="links-more">
        <summary>Flere felter</summary>
        ${initial.barcode ? `<p class="g-sub tnum">Stregkode ${esc(initial.barcode)}</p>` : ""}
        <div class="field-grid" style="margin-top:10px">
          <div class="field">
            <label for="f-cat">Område</label>
            <select id="f-cat" class="select">
              ${categories.map((c) => `<option value="${esc(c.id)}" ${c.id === (initial.category || "mad") ? "selected" : ""}>${esc(c.name)}</option>`).join("")}
            </select>
          </div>
          <div class="field">
            <label for="f-check">Tjeklistepunkt</label>
            <select id="f-check" class="select">
              <option value="">Ingen kobling</option>
              ${activeChecklist.map((c) => `<option value="${esc(c.id)}" ${c.id === initial.checklistId ? "selected" : ""}>${esc(c.title)}</option>`).join("")}
            </select>
          </div>
        </div>
        <div class="field" style="margin-top:10px">
          <label for="f-photo">Foto (gemmes kun lokalt)</label>
          <input type="file" id="f-photo" class="input" accept="image/*" capture="environment">
        </div>
      </details>
      <div id="photo-preview">${photoData ? `<img class="item-thumb" src="${esc(photoData)}" alt="Valgt foto">` : ""}</div>
      <p class="g-sub form-error" id="item-error" role="alert" hidden></p>
      <div class="btn-row">
        <button type="submit" class="btn-primary">${isEdit ? "Gem ændringer" : "Gem i forråd"}</button>
      </div>
    </form>
  `, (body) => {
    if (photoData) body.dataset.photo = photoData;
    body.querySelector("#f-name").addEventListener("input", (e) => { e.target.dataset.touched = "1"; });
    body.querySelector("#f-amount").addEventListener("input", (e) => { e.target.dataset.touched = "1"; });
    body.querySelector("#f-unit").addEventListener("change", (e) => { e.target.dataset.touched = "1"; });
    const markPlaced = () => { body.dataset.userPlaced = "1"; };
    const kcalInput = body.querySelector("#f-kcal");
    kcalInput.addEventListener("input", () => {
      if (kcalInput.value.trim() === "") {
        delete kcalInput.dataset.touched;
      } else {
        kcalInput.dataset.touched = "1";
        kcalInput.dataset.source = "manuel";
      }
      updateNutritionForm(body, initial);
    });
    body.querySelectorAll("[data-macro]").forEach((input) => {
      input.addEventListener("input", () => {
        input.dataset.touched = "1";
        updateNutritionForm(body, initial);
      });
    });
    const nutritionChanged = (e) => {
      const id = e.target?.id || "";
      if (id === "f-name" && (!isEdit || !body.dataset.userPlaced && fromScan)) {
        if (!body.dataset.userPlaced) {
          let tags = [];
          try { tags = JSON.parse(body.dataset.offTags || "[]"); } catch (_) {}
          const nm = body.querySelector("#f-name").value.trim();
          if (nm) {
            const pl = suggestStockPlacement({ name: nm, categoriesTags: tags });
            const sec = body.querySelector("#f-section");
            if (sec.value !== "udstyr") {
              sec.value = pl.stockSection;
              body.querySelector("#f-cat").value = pl.category;
              body.querySelector("#f-check").value = pl.checklistId;
              body.querySelector("#f-group").value = pl.foodGroup;
              syncGroupVisibility(body);
            }
          }
        }
      }
      if (["f-name", "f-section", "f-group", "f-amount", "f-unit", "f-cat"].includes(id)) body.dataset.nutritionDirty = "1";
      updateNutritionForm(body, initial);
    };
    body.addEventListener("input", (e) => { if (e.target !== kcalInput) nutritionChanged(e); });
    body.addEventListener("change", (e) => { if (e.target !== kcalInput) nutritionChanged(e); });
    body.addEventListener("nutritionchange", () => updateNutritionForm(body, initial));
    updateNutritionForm(body, initial);
    body.querySelector("#f-section").addEventListener("change", () => { markPlaced(); syncGroupVisibility(body); });
    body.querySelector("#f-group").addEventListener("change", markPlaced);
    body.querySelector("#f-cat").addEventListener("change", markPlaced);

    body.querySelector("#f-photo").addEventListener("change", async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      photoData = await downscaleImageFile(file);
      body.dataset.photo = photoData;
      body.querySelector("#photo-preview").innerHTML = `<img class="item-thumb" src="${esc(photoData)}" alt="Valgt foto">`;
    });

    body.querySelector("#item-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const err = body.querySelector("#item-error");
      const expiryDate = body.querySelector("#f-expiry").value || "";
      const noExpiry = body.querySelector("#f-no-expiry").checked;
      if (!expiryDate && !noExpiry) {
        err.hidden = false;
        err.textContent = "Skriv udløbsdatoen, eller vælg Ingen udløbsdato.";
        body.querySelector("#f-expiry").focus();
        return;
      }
      const kcalRaw = body.querySelector("#f-kcal").value.trim();
      if (body.querySelector("#f-section").value !== "udstyr" && kcalRaw !== "" && (!Number.isFinite(Number(kcalRaw)) || Number(kcalRaw) < 0)) {
        err.hidden = false;
        err.textContent = "Skriv kcal som et tal på 0 eller mere.";
        body.querySelector("#f-kcal").focus();
        return;
      }
      if (body.querySelector("#f-section").value !== "udstyr") {
        for (const input of body.querySelectorAll("[data-macro]")) {
          const raw = input.value.trim();
          if (input.validity.badInput || (raw !== "" && nutrientNumber(raw) === null)) {
            err.hidden = false;
            err.textContent = "Skriv næringsværdier som tal på 0 eller mere.";
            input.focus();
            return;
          }
        }
      }
      if (body.querySelector("#f-section").value !== "udstyr" && body.querySelector("#f-kcal").validity.badInput) {
        err.hidden = false;
        err.textContent = "Skriv kcal som et tal på 0 eller mere.";
        body.querySelector("#f-kcal").focus();
        return;
      }
      const nutrition = formNutritionItem(body, initial);
      const stockSection = body.querySelector("#f-section").value;
      let category = nutrition.category;
      let checklistId = nutrition.checklistId;
      // Hold den gamle kategori i sync med den valgte del af forrådet.
      if (!body.dataset.userPlaced || true) {
        if (stockSection === "drikke" && category !== "vand" && category !== "mad") category = "mad";
        if (stockSection === "mad" && category !== "mad") category = "mad";
        if (stockSection === "udstyr" && ["mad", "vand"].includes(category)) category = "stroem";
        if (stockSection === "drikke" && category === "vand") checklistId = checklistId || "vand_drikkevand";
      }
      const name = body.querySelector("#f-name").value.trim() || (initial.barcode ? `Vare ${initial.barcode}` : "Uden navn");
      let offTags = initial.offTags || [];
      try { if (body.dataset.offTags) offTags = JSON.parse(body.dataset.offTags); } catch (_) {}
      const item = {
        ...(isEdit ? initial : {}),
        id: initial.id || uid(),
        barcode: initial.barcode || "",
        name,
        category,
        checklistId,
        stockSection,
        foodGroup: stockSection === "mad" ? body.querySelector("#f-group").value : "",
        offTags,
        count: Math.max(1, Number(body.querySelector("#f-count").value) || 1),
        amount: Math.max(0, Number(body.querySelector("#f-amount").value) || 0),
        unit: body.querySelector("#f-unit").value,
        expiryDate: noExpiry ? "" : expiryDate,
        location: body.querySelector("#f-location").value.trim(),
        photo: body.dataset.photo || photoData || null,
        updatedAt: new Date().toISOString(),
      };
      delete item.fromScan;
      for (const m of MACROS) {
        if (stockSection === "udstyr") delete item[m.key];
        else item[m.key] = nutrientNumber(body.querySelector('[data-macro="' + m.key + '"]').value);
      }
      if (stockSection === "udstyr") {
        delete item.kcalPerUnit;
        delete item.kcalSource;
      } else {
        const k = body.querySelector("#f-kcal");
        if (k.value.trim() === "") {
          item.kcalPerUnit = estimateItemKcal(item);
          item.kcalSource = "skøn";
        } else {
          item.kcalPerUnit = Math.max(0, Number(k.value));
          item.kcalSource = k.dataset.source || "skøn";
        }
        if (isDrinkingWater(item)) item.kcalPerUnit = 0;
        if (body.dataset.packageMl) item.packageMl = Number(body.dataset.packageMl);
        if (stockSection === "mad") {
          item.checklistId = item.checklistId || "mad_lager";
          if (!item.foodGroup) item.foodGroup = classifyStockItem(item).group;
        }
      }
      await putInventoryItem(item);
      if (item.barcode) {
        await putBarcodeEntry({
          barcode: item.barcode,
          name: item.name,
          category: item.category,
          checklistId: item.checklistId,
          stockSection: item.stockSection,
          foodGroup: item.foodGroup,
          offTags: item.offTags,
          amount: item.amount,
          unit: item.unit,
          photo: item.photo,
          kcalPerUnit: stockSection === "udstyr" ? null : item.kcalPerUnit,
          kcalSource: stockSection === "udstyr" ? null : item.kcalSource,
          ...storedMacros(item),
          macrosVersion: 1,
          packageMl: item.packageMl || null,
        });
      }
      ui.lookupToken = null;
      closeModal();
      const place = classifyStockItem(item);
      if (place.section === "udstyr") {
        ui.tab = "planer";
        ui.crisisView = "udstyr";
      } else {
        ui.tab = "forraad";
        ui.stockSection = "alt";
        if (ui.foodGroup !== "alle" && ui.foodGroup !== productFilterId(item)) ui.foodGroup = "alle";
        if (ui.stockQuery && !getFoodStock([item], "alle", ui.stockQuery).items.length) ui.stockQuery = "";
      }
      ui.highlightId = item.id;
      await reloadState();
      showToast(isEdit ? "Vare opdateret." : `${item.name} er gemt under ${place.section === "udstyr" ? "Udstyr og medicin" : getStockGroup(item).name}.`);
      const row = document.querySelector(`#stock-results [data-item-row="${CSS.escape(item.id)}"]`);
      if (row) row.scrollIntoView({ block: "center" });
    });

    const btnUsed = body.querySelector("#btn-item-used");
    if (btnUsed) {
      btnUsed.addEventListener("click", async () => {
        closeModal();
        await handleMarkUsed(initial.id);
      });
    }
    const btnDel = body.querySelector("#btn-item-del");
    if (btnDel) {
      btnDel.addEventListener("click", async () => {
        if (!window.confirm(`Slet "${initial.name || "varen"}" fra forrådet?`)) return;
        await deleteInventoryItem(initial.id);
        closeModal();
        await reloadState();
        showToast("Vare slettet.");
      });
    }

    if (fromScan && initial.barcode) {
      fillFromLookup(initial.barcode, body, token);
      const exp = body.querySelector("#f-expiry");
      if (exp) exp.focus({ preventScroll: true });
    }
  });
}

function openContactModal() {
  openModal("Tilføj kontakt", `
    <form id="contact-form" class="stack">
      <div class="field">
        <label for="c-name">Navn</label>
        <input type="text" id="c-name" class="input" required placeholder="Fx Mor eller nabo">
      </div>
      <div class="field">
        <label for="c-rel">Relation (valgfri)</label>
        <input type="text" id="c-rel" class="input" placeholder="Fx Familie, nabo, egen læge">
      </div>
      <div class="field">
        <label for="c-phone">Telefonnummer</label>
        <input type="tel" id="c-phone" class="input tnum" placeholder="Fx 12 34 56 78">
      </div>
      <button type="submit" class="btn-primary">Gem kontakt</button>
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
      await reloadState();
      showToast("Kontakt gemt lokalt.");
    });
  });
}

function openSettingsModal() {
  const { settings } = ui.state;
  const due = isMonthlyCheckDue(settings.lastMonthlyCheck);

  const settingsHtml = `
    <form id="settings-form" class="stack">
      <div class="field">
        <label for="s-persons">Antal personer i husstanden</label>
        <input type="number" id="s-persons" class="input tnum" min="1" max="20" value="${esc(settings.persons)}">
      </div>
      <div class="field">
        <label for="s-days">Beredskab til</label>
        <select id="s-days" class="select">
          <option value="3" ${Number(settings.targetDays) !== 7 ? "selected" : ""}>3 døgn</option>
          <option value="7" ${Number(settings.targetDays) === 7 ? "selected" : ""}>7 døgn</option>
        </select>
      </div>
      <label class="check-row">
        <input type="checkbox" id="s-pets" ${settings.hasPets ? "checked" : ""}>
        <span>Jeg har kæledyr</span>
      </label>
      <button type="button" class="crow" id="btn-region-picker" aria-haspopup="menu" aria-expanded="${ui.regionMenuOpen}"><span class="k">Region</span><span class="v">${esc(getRegionById(settings.region).shortName)}</span></button>
      <button type="submit" class="btn-primary">Gem indstillinger</button>
    </form>

    <div class="stack" style="border-top:1px solid var(--hairline);padding-top:14px">
      <div class="lbl">Månedligt tjek</div>
      <p class="g-sub">Sidst gennemført: <span class="tnum">${esc(settings.lastMonthlyCheck || "Ikke udført endnu")}</span>${due ? " · Tid til tjek" : ""}</p>
      <button type="button" class="btn-glass" id="btn-run-monthly">Åbn månedlig gennemgang</button>
    </div>

    <div class="stack" style="border-top:1px solid var(--hairline);padding-top:14px">
      <div class="lbl">Sikkerhedskopi (JSON)</div>
      <div class="btn-row">
        <button type="button" class="btn-glass" id="btn-export-backup">Eksportér backup</button>
        <label class="btn-glass" style="cursor:pointer">
          Importér backup
          <input type="file" id="input-import-backup" accept="application/json,.json" hidden>
        </label>
      </div>
      <div class="source-note">Beredt v${APP_VERSION}. Baseret på "Forberedt på kriser" (Styrelsen for Samfundssikkerhed, 2026).</div>
    </div>
  `;
  mainEl.innerHTML = `<div class="stack">${subpageHead("Indstillinger og backup")}<div class="glass card-pad stack" id="settings-page">${settingsHtml}</div></div>`;
  const mountSettings = (body) => {
    body.querySelector("#settings-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      await saveSettings({
        ...ui.state.settings,
        persons: Math.max(1, Number(body.querySelector("#s-persons").value) || 1),
        hasPets: body.querySelector("#s-pets").checked,
        targetDays: Number(body.querySelector("#s-days").value) === 7 ? 7 : 3,
      });
      await reloadState();
      showToast("Indstillinger gemt.");
    });

    body.querySelector("#btn-run-monthly").addEventListener("click", openMonthlyCheckModal);
    body.querySelector("#btn-region-picker").addEventListener("click", () => {
      if (ui.regionMenuOpen) closeRegionMenu();
      else openRegionMenu();
    });

    body.querySelector("#btn-export-backup").addEventListener("click", async () => {
      const data = await exportBackup();
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `beredt-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      showToast("Backup eksporteret.");
    });

    body.querySelector("#input-import-backup").addEventListener("change", async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        const text = await file.text();
        await importBackup(JSON.parse(text));
        closeModal();
        await reloadState();
        showToast("Backup gendannet.");
      } catch (err) {
        showToast(err.message || "Kunne ikke importere backup.");
      }
    });
  };
  mountSettings(mainEl.querySelector("#settings-page"));
}


function openMonthlyCheckModal() {
  openModal("Månedligt tjek", `
    <ol class="phase-list">
      <li>Tjek at powerbank og lommelygte er opladet.</li>
      <li>Tjek udløbsdato på vand, mad og medicin under Forråd.</li>
      <li>Tjek at FM-radioen har friske batterier og kan fange DR P4.</li>
    </ol>
    <button type="button" class="btn-primary" id="btn-monthly-done">Markér gennemført i dag</button>
  `, (body) => {
    body.querySelector("#btn-monthly-done").addEventListener("click", async () => {
      const today = new Date().toISOString().slice(0, 10);
      await saveSettings({ ...ui.state.settings, lastMonthlyCheck: today });
      closeModal();
      await reloadState();
      showToast("Månedligt tjek registreret.");
    });
  });
}

// ============================================================
// SHELL EVENTS & SERVICE WORKER
// ============================================================
function bindShellEvents() {
  document.querySelectorAll(".glass-tabbar .t").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (ui.regionMenuOpen) closeRegionMenu();
      syncNav();
      if (btn.dataset.tab === "planer") ui.crisisView = "oversigt";
      if (btn.dataset.tab === "mere") ui.moreView = "oversigt";
      ui.tab = btn.dataset.tab;
      window.scrollTo({ top: 0 });
      render();
    });
  });

  regionBackdrop.addEventListener("click", closeRegionMenu);

  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (ui.regionMenuOpen) closeRegionMenu();
      else if (!modalRoot.hidden) goBack();
    }
  });

  window.addEventListener("online", updateOnlineBadge);
  window.addEventListener("offline", updateOnlineBadge);
}

async function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) return;
  try {
    const hadController = Boolean(navigator.serviceWorker.controller);
    let reloaded = false;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (!hadController || reloaded) return;
      reloaded = true;
      window.location.reload();
    });
    const reg = await navigator.serviceWorker.register("./sw.js", { updateViaCache: "none" });
    reg.update().catch(() => {});
  } catch (_) {}
}

async function init() {
  updateOnlineBadge();
  bindShellEvents();
  await reloadState();
  initNavigation();
  registerServiceWorker();
}

init();
