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
  suggestStockPlacement,
  getStockView, getStockOverview, getStockGroup,
  getSoonExpiring,
  buildPlanCards,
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
  stockSort: "kategori",
  soonOpen: false,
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
    } else ui.crisisView = "oversigt";
  } else if (p.tab === "mere") {
    ui.moreView = p.sub || "oversigt";
  } else if (p.tab === "forraad") {
    const next = p.sub || "alt";
    if (ui.stockSection !== next) ui.foodGroup = "alle";
    ui.stockSection = next;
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

  const hasterHtml = urgentItems.length > 0
    ? `
      <section class="glass haster" aria-label="Varer der udløber snart">
        <div class="haster-top">
          <span class="lbl">Haster</span>
          <span class="cnt">${urgentItems.length === 1 ? "1 vare udløber snart" : `${urgentItems.length} varer kræver opmærksomhed`}</span>
        </div>
        ${urgentItems.slice(0, 4).map((item) => {
          const isExp = item.daysLeft < 0;
          const dateLabel = isExp ? "Udløbet" : formatShortDateDa(item.expiryDate);
          return `
            <button type="button" class="hrow ${isExp ? "expired" : ""}" data-open-item="${esc(item.id)}">
              <span class="k">${esc(item.name)}</span>
              <span class="v">${esc(dateLabel)}</span>
            </button>
          `;
        }).join("")}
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
  const meta = itemMeta(it);
  return `
    <li class="srow ${ui.highlightId === it.id ? "fresh" : ""}" data-item-row="${esc(it.id)}">
      <button type="button" class="srow-btn" data-edit-item="${esc(it.id)}" aria-label="Redigér ${esc(it.name || "Uden navn")}, ${esc(meta)}, ${esc(exp.text)}">
        <span class="srow-main">
          <span class="srow-name">${esc(it.name || "Uden navn")}</span>
          <span class="srow-meta tnum">${esc(meta)}</span>
        </span>
        ${it.expiryDate ? `<span class="srow-exp tnum ${exp.cls}">${esc(exp.text)}</span>` : ""}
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

function stockResultsHtml() {
  const section = ui.stockSection;
  const overview = getStockOverview(ui.state.inventory, {
    section, foodGroup: ui.foodGroup, query: ui.stockQuery, sort: ui.stockSort,
  });
  if (!overview.items.length) {
    const emptyText = ui.stockQuery.trim()
      ? `Ingen varer matcher "${esc(ui.stockQuery.trim())}".`
      : section === "alt"
        ? "Dit lager er tomt."
        : section === "drikke"
          ? "Ingen drikkevarer på lager."
          : section === "udstyr"
            ? "Intet udstyr på lager."
            : "Ingen mad i denne kategori.";
    return `<section class="glass stock-list stock-empty"><p class="empty">${emptyText}</p></section>`;
  }
  return overview.groups.map((g) => `
    <section class="stock-group">
      <div class="stock-group-head">
        <h2>${ui.stockSort === "kategori" ? esc(g.name) : "Varer"}</h2>
        <span class="tnum">${countLabel(g.items.length)}</span>
      </div>
      <div class="glass stock-list">
        <ul class="slist">${g.items.map((it) => stockRow(it, { showWhere: ui.stockSort !== "kategori" && section === "alt" })).join("")}</ul>
      </div>
    </section>`).join("");
}

function renderForraad() {
  scheduleNav();
  const { settings, inventory, manualChecks, shoppingExtra, shoppingChecked } = ui.state;
  const days = settings.targetDays;
  const section = ui.stockSection;
  const view = getStockView(inventory, "mad", "alle");
  const soon = getSoonExpiring(inventory, new Date(), 30);
  const expiredCount = soon.filter((it) => it.daysLeft < 0).length;
  const evaluation = evaluateChecklist(inventory, manualChecks, settings, days);
  const shopList = buildShoppingList(inventory, manualChecks, shoppingExtra, settings, days);
  const uncheckedCount = shopList.filter((item) => !((shoppingChecked && shoppingChecked[item.id]) || item.checked)).length;
  const sectionNames = { alt: "Alt", mad: "Mad", drikke: "Drikke", udstyr: "Udstyr" };

  const chips = section === "mad"
    ? `<div class="chips" role="group" aria-label="Madkategorier">
        ${[{ id: "alle", name: "Alle" }, ...FOOD_GROUPS].map((g) => `
          <button type="button" class="chip ${ui.foodGroup === g.id ? "on" : ""}" data-food-group="${g.id}" aria-pressed="${ui.foodGroup === g.id}">${esc(g.name)}${view.counts[g.id] ? ` <span class="tnum">${view.counts[g.id]}</span>` : ""}</button>
        `).join("")}
      </div>`
    : "";

  let soonText = soon.length === 1
    ? "1 vare udløber inden for 30 dage"
    : `${soon.length} varer udløber inden for 30 dage`;
  if (expiredCount > 0) {
    soonText = `${countLabel(soon.length)} udløbet eller nær udløb`;
  }

  mainEl.innerHTML = `
    <div class="stock">
      ${section !== "alt" ? `<div class="stock-back">${backButtonHtml()}</div>` : ""}
      <header class="page-head">
        <h1 class="page-title">Forråd</h1>
        <button type="button" class="btn-w head-scan" id="btn-scan-vare">Scan vare</button>
      </header>

      <div class="seg seg4" role="group" aria-label="Vælg del af forrådet">
        ${["alt", "mad", "drikke", "udstyr"].map((s) => `
          <button type="button" class="${section === s ? "on" : ""}" data-section="${s}" aria-pressed="${section === s}">${sectionNames[s]}</button>
        `).join("")}
      </div>

      ${soon.length > 0 ? `
        <section class="glass soon soon-compact" aria-label="Snart udløb">
          <button type="button" class="soon-toggle" id="btn-soon-toggle" aria-expanded="${ui.soonOpen}" aria-controls="soon-list">
            <span>${esc(soonText)}</span>
            <span class="soon-action">${ui.soonOpen ? "Skjul" : "Vis"}</span>
          </button>
          <ul class="slist" id="soon-list" ${ui.soonOpen ? "" : "hidden"}>
            ${soon.map((it) => stockRow(it, { showWhere: true })).join("")}
          </ul>
        </section>` : ""}

      <div class="stock-tools">
        <input type="search" id="stock-search" class="input" placeholder="Søg i forråd" aria-label="Søg efter vare, kategori eller placering" autocomplete="off" enterkeyhint="search" value="${esc(ui.stockQuery)}">
        <label class="sort-wrap">
          <span class="sr-only">Sortér forråd</span>
          <select id="stock-sort" class="select" aria-label="Sortér forråd">
            <option value="kategori" ${ui.stockSort === "kategori" ? "selected" : ""}>Kategori</option>
            <option value="dato" ${ui.stockSort === "dato" ? "selected" : ""}>Udløbsdato</option>
            <option value="navn" ${ui.stockSort === "navn" ? "selected" : ""}>Navn</option>
          </select>
        </label>
      </div>

      ${chips}

      <div id="stock-results">${stockResultsHtml()}</div>
      <p class="sr-only" id="stock-live" role="status" aria-live="polite"></p>

      <div class="sub-actions">
        <button type="button" class="txt-btn" id="btn-add-manual">Tilføj vare manuelt</button>
        ${section === "udstyr" || section === "alt" ? '<button type="button" class="txt-btn" id="btn-open-checklist">Tjekliste for udstyr</button>' : ""}
      </div>

      <section class="glass compact-list" aria-label="Parathed og indkøb">
        <div class="crow">
          <span class="k">Parathed</span>
          <span class="seg mini" role="group" aria-label="Vælg mål i døgn">
            <button type="button" class="${days === 3 ? "on" : ""}" data-days="3" aria-pressed="${days === 3}">3 døgn</button>
            <button type="button" class="${days === 7 ? "on" : ""}" data-days="7" aria-pressed="${days === 7}">7 døgn</button>
          </span>
          <span class="v tnum">${evaluation.readinessScore} %</span>
        </div>
        <button type="button" class="crow" id="btn-open-indkoeb">
          <span class="k">Indkøbsliste (${uncheckedCount})</span>
          <span class="v">Se liste</span>
        </button>
      </section>
    </div>
  `;

  const results = document.getElementById("stock-results");
  bindStockRows(mainEl);

  const updateResults = () => {
    results.innerHTML = stockResultsHtml();
    bindStockRows(results);
    const n = getStockOverview(ui.state.inventory, { section, foodGroup: ui.foodGroup, query: ui.stockQuery, sort: ui.stockSort }).items.length;
    document.getElementById("stock-live").textContent = countLabel(n);
  };
  document.getElementById("stock-search").addEventListener("input", (e) => {
    ui.stockQuery = e.target.value;
    updateResults();
  });
  document.getElementById("stock-sort").addEventListener("change", (e) => {
    ui.stockSort = e.target.value;
    updateResults();
  });
  const soonToggle = document.getElementById("btn-soon-toggle");
  if (soonToggle) soonToggle.addEventListener("click", () => {
    ui.soonOpen = !ui.soonOpen;
    soonToggle.setAttribute("aria-expanded", String(ui.soonOpen));
    document.getElementById("soon-list").hidden = !ui.soonOpen;
    soonToggle.querySelector(".soon-action").textContent = ui.soonOpen ? "Skjul" : "Vis";
  });

  mainEl.querySelectorAll("[data-section]").forEach((btn) => {
    btn.addEventListener("click", () => {
      ui.stockSection = btn.dataset.section;
      ui.foodGroup = "alle";
      ui.highlightId = "";
      renderForraad();
    });
  });
  mainEl.querySelectorAll("[data-food-group]").forEach((btn) => {
    btn.addEventListener("click", () => {
      ui.foodGroup = btn.dataset.foodGroup;
      renderForraad();
    });
  });
  mainEl.querySelectorAll("[data-days]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const nextDays = Number(btn.dataset.days) === 7 ? 7 : 3;
      if (nextDays === ui.state.settings.targetDays) return;
      await saveSettings({ ...ui.state.settings, targetDays: nextDays });
      await reloadState();
    });
  });

  document.getElementById("btn-scan-vare").addEventListener("click", openScannerModal);
  document.getElementById("btn-open-indkoeb").addEventListener("click", openShoppingModal);
  document.getElementById("btn-add-manual").addEventListener("click", () => {
    const preset = section === "drikke"
      ? { category: "vand", checklistId: "vand_drikkevand", stockSection: "drikke", unit: "L" }
      : section === "udstyr"
        ? { category: "stroem", stockSection: "udstyr" }
        : { category: "mad", checklistId: "mad_lager", stockSection: "mad", foodGroup: section === "mad" && ui.foodGroup !== "alle" ? ui.foodGroup : "" };
    openItemModal(preset);
  });
  const checklistBtn = document.getElementById("btn-open-checklist");
  if (checklistBtn) checklistBtn.addEventListener("click", openEquipmentChecklist);
}

function openEquipmentChecklist() {
  const { settings, inventory, manualChecks } = ui.state;
  const areas = getForraadAreas(inventory, manualChecks, settings, settings.targetDays).filter((a) => !["mad", "vand"].includes(a.id));
  openModal("Tjekliste for udstyr", `
    ${areas.map((area) => `
      <div class="lbl">${esc(area.name)} · ${esc(area.statusText)}</div>
      <ul class="g-list">
        ${area.rows.map((row) => `
          <li class="g-row">
            <div class="g-main checklist-main">
              <div class="g-ttl">${esc(row.title)}</div>
              <div class="g-sub check-status">${esc(row.statusText)}</div>
            </div>
            <button type="button" class="btn-glass" data-toggle-check="${esc(row.id)}" aria-pressed="${row.isManual}">${row.isManual ? "Klaret" : "Markér klaret"}</button>
          </li>
        `).join("")}
      </ul>
    `).join("")}
  `, (body) => {
    body.querySelectorAll("[data-toggle-check]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const id = btn.dataset.toggleCheck;
        const next = { ...(ui.state.manualChecks || {}) };
        next[id] = !next[id];
        await saveManualChecks(next);
        await reloadState();
        openEquipmentChecklist();
      });
    });
  });
}

function openAreaModal(areaId) {
  // Bruges fra Planer: vis udstyrets tjekliste, eller spring til Mad/Drikke.
  if (areaId === "mad" || areaId === "vand") {
    ui.stockSection = areaId === "vand" ? "drikke" : "mad";
    ui.tab = "forraad";
    render();
    return;
  }
  ui.stockSection = "udstyr";
  ui.tab = "forraad";
  render();
  openEquipmentChecklist();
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
  </div>`;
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
  const fmtStep = (text) => esc(text.replaceAll("{RADIO}", region.primaryRadio));
  const stepCards = cards.filter((c) => c.kind === "step");
  const doneCount = stepCards.filter((c, i) => checks[`${plan.id}:${cards.indexOf(c)}`]).length;

  const body = card.kind === "step"
    ? `
      <div class="phase-label ${card.urgent ? "urgent" : ""}">${esc(card.phase)}, trin ${card.index} af ${card.total}</div>
      <p class="step-text">${fmtStep(card.text)}</p>
      <button type="button" class="check-step ${checks[`${plan.id}:${idx}`] ? "done" : ""}" id="btn-step-check" aria-pressed="${Boolean(checks[`${plan.id}:${idx}`])}">
        ${checks[`${plan.id}:${idx}`] ? "Klaret" : "Markér trin som klaret"}
      </button>`
    : `
      <div class="phase-label">Udstyr</div>
      <ul class="g-list">
        ${linkedRows.map((row) => `
          <li class="g-row">
            <div class="g-main">
              <div class="g-ttl">${esc(row.title)}</div>
              <div class="g-sub" style="color:${row.covered ? "var(--sage)" : "var(--warm)"}">${esc(row.statusText)}</div>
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
function sirenGraphic(kind) {
  // Egen illustration af signalmønsteret (ikke pjecens billede).
  const stroke = "rgba(255,255,255,0.92)";
  let shapes = "";
  if (kind === 0) {
    // Søg indenfor: tonen stiger hurtigt og falder langsomt, gentages fire gange.
    for (let i = 0; i < 4; i++) {
      const x = 8 + i * 76;
      shapes += `<path d="M${x} 62 L${x + 14} 12 Q${x + 40} 30 ${x + 66} 62 Z" fill="rgba(255,210,168,0.85)"/>`;
    }
  } else if (kind === 1) {
    // Luftalarm: hurtigt faldende toner på ca. ét sekund hver.
    for (let i = 0; i < 18; i++) {
      const x = 8 + i * 17;
      shapes += `<path d="M${x} 12 Q${x + 6} 30 ${x + 13} 62 L${x + 13} 62 L${x} 62 Z" fill="rgba(255,180,172,0.88)"/>`;
    }
  } else {
    // Afvarsling: én lang, ensartet tone.
    shapes = `<path d="M8 62 L8 22 L304 22 L304 62 Z" fill="rgba(185,224,194,0.85)"/>`;
  }
  return `<svg class="siren-graf" viewBox="0 0 320 78" role="img" aria-label="Signalmønster" focusable="false">
    <line x1="4" y1="62" x2="316" y2="62" stroke="${stroke}" stroke-opacity="0.35" stroke-width="1.5"/>
    ${shapes}
    <text x="6" y="75" fill="rgba(255,255,255,0.6)" font-size="9">0 sek</text>
    <text x="314" y="75" text-anchor="end" fill="rgba(255,255,255,0.6)" font-size="9">45 sek</text>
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
    <button type="button" class="btn-glass" id="btn-scanner-manual">Tilføj vare uden stregkode</button>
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
      openItemModal({ category: "mad", stockSection: "mad" });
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

  try {
    const cached = await getBarcodeEntry(barcode);
    if (cached) {
      applyFound(cached, "Kendte varer");
      return;
    }
  } catch (_) {}

  if (!navigator.onLine) {
    setStatus("Offline. Udfyld selv navn og kategori.");
    return;
  }
  setStatus("Finder produktet...");
  const found = await lookupOpenFoodFacts(barcode);
  if (ui.lookupToken !== token || !body.isConnected) return;
  if (found) applyFound(found, "Fundet");
  else setStatus("Produktet blev ikke fundet. Udfyld selv navn og kategori.");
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
      const stockSection = body.querySelector("#f-section").value;
      let category = body.querySelector("#f-cat").value;
      let checklistId = body.querySelector("#f-check").value;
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
        });
      }
      ui.lookupToken = null;
      closeModal();
      const place = classifyStockItem(item);
      ui.tab = "forraad";
      if (ui.stockSection !== "alt" && ui.stockSection !== place.section) ui.stockSection = "alt";
      if (ui.stockQuery && !getStockOverview([item], { query: ui.stockQuery }).items.length) ui.stockQuery = "";
      if (place.section === "mad") ui.foodGroup = "alle";
      ui.highlightId = item.id;
      await reloadState();
      showToast(isEdit ? "Vare opdateret." : `${item.name} er gemt under ${getStockGroup(item).name}.`);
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
