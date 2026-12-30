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
} from "./db.js";
import {
  downscaleImageFile,
  fetchImageAsDataUrl,
  lookupOpenFoodFacts,
} from "./scanner.js";

const ui = {
  tab: "hjem",
  activePlanId: ACTION_PLANS[0].id,
  contactsViewMode: "region",
  regionMenuOpen: false,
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
  }, 2800);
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
// MODAL HELPERS
// ============================================================
function closeModal() {
  if (ui.activeScanner) {
    try { ui.activeScanner.stop().catch(() => {}); } catch (_) {}
    ui.activeScanner = null;
  }
  modalRoot.hidden = true;
  modalRoot.innerHTML = "";
}

function openModal(title, html, onMount) {
  closeModal();
  modalRoot.innerHTML = `
    <div class="modal-card" role="dialog" aria-modal="true" aria-label="${esc(title)}">
      <div class="modal-head">
        <h2>${esc(title)}</h2>
        <button type="button" class="txt-btn" id="btn-modal-close" aria-label="Luk vindue">Luk</button>
      </div>
      <div class="modal-body" id="modal-body">${html}</div>
    </div>
  `;
  modalRoot.hidden = false;
  const closeBtn = modalRoot.querySelector("#btn-modal-close");
  closeBtn.addEventListener("click", closeModal);
  modalRoot.onclick = (e) => {
    if (e.target === modalRoot) closeModal();
  };
  const body = modalRoot.querySelector("#modal-body");
  if (onMount) onMount(body);
  closeBtn.focus();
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
          <span class="lbl">Nødinfo · ${esc(region.shortName)}</span>
          <span class="chg">Tryk for at ringe</span>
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
    render();
  });

  document.getElementById("btn-go-radio").addEventListener("click", () => {
    ui.tab = "kontakter";
    render();
    const el = document.getElementById("radio-section");
    if (el) el.scrollIntoView({ behavior: "smooth" });
  });
}

// ============================================================
// TAB 2: FORRÅD
// ============================================================
function renderForraad() {
  const { settings, inventory, manualChecks, shoppingExtra, shoppingChecked } = ui.state;
  const days = settings.targetDays;
  const areas = getForraadAreas(inventory, manualChecks, settings, days);
  const doneAreas = areas.filter((a) => a.tone === "ok").length;
  const shopList = buildShoppingList(inventory, manualChecks, shoppingExtra, settings, days);
  const uncheckedCount = shopList.filter((item) => !((shoppingChecked && shoppingChecked[item.id]) || item.checked)).length;

  mainEl.innerHTML = `
    <div>
      <header class="page-head">
        <h1 class="page-title">Forråd</h1>
      </header>

      <div class="seg" role="group" aria-label="Vælg mål i døgn">
        <button type="button" class="${days === 3 ? "on" : ""}" data-days="3" aria-pressed="${days === 3}">3 døgn</button>
        <button type="button" class="${days === 7 ? "on" : ""}" data-days="7" aria-pressed="${days === 7}">7 døgn</button>
      </div>

      <div class="f-sum">
        <span class="sec-lbl">Områder</span>
        <span class="a tnum">${doneAreas} af ${areas.length} klar</span>
      </div>

      <section class="glass f-list" aria-label="Beredskabsområder">
        ${areas.map((area) => `
          <button type="button" class="frow ${area.tone}" data-open-area="${esc(area.id)}">
            <span class="k">${esc(area.name)}</span>
            <span class="v">${esc(area.statusText)}</span>
          </button>
        `).join("")}
      </section>

      <div class="scan-wrap">
        <button type="button" class="btn-primary" id="btn-scan-vare">Scan vare</button>
      </div>

      <section class="glass indk">
        <button type="button" class="frow" id="btn-open-indkoeb">
          <span class="k">Indkøbsliste (${uncheckedCount})</span>
          <span class="v">Se liste</span>
        </button>
      </section>

      <div class="sub-actions">
        <button type="button" class="txt-btn" id="btn-add-manual">Tilføj vare manuelt</button>
      </div>
    </div>
  `;

  mainEl.querySelectorAll("[data-days]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const nextDays = Number(btn.dataset.days) === 7 ? 7 : 3;
      if (nextDays === ui.state.settings.targetDays) return;
      await saveSettings({ ...ui.state.settings, targetDays: nextDays });
      await reloadState();
    });
  });

  mainEl.querySelectorAll("[data-open-area]").forEach((btn) => {
    btn.addEventListener("click", () => openAreaModal(btn.dataset.openArea));
  });

  document.getElementById("btn-scan-vare").addEventListener("click", openScannerModal);
  document.getElementById("btn-open-indkoeb").addEventListener("click", openShoppingModal);
  document.getElementById("btn-add-manual").addEventListener("click", () => openItemModal({ category: "mad" }));
}

function openAreaModal(areaId) {
  const { settings, inventory, manualChecks } = ui.state;
  const days = settings.targetDays;
  const areas = getForraadAreas(inventory, manualChecks, settings, days);
  const area = areas.find((a) => a.id === areaId);
  if (!area) return;

  const areaItems = inventory.filter((it) => it.category === areaId && (Number(it.count) || 0) > 0);

  openModal(area.name, `
    <div class="lbl">Tjekliste</div>
    <ul class="g-list">
      ${area.rows.map((row) => `
        <li class="g-row">
          <div class="g-main">
            <div class="g-ttl">${esc(row.title)}</div>
            <div class="g-sub">${esc(row.statusText)}</div>
          </div>
          <div class="g-actions">
            <button type="button" class="btn-glass" data-toggle-check="${esc(row.id)}">
              ${row.isManual ? "Klaret" : "Markér klaret"}
            </button>
          </div>
        </li>
      `).join("")}
    </ul>

    <div class="lbl" style="margin-top:8px">Varer på lager (${areaItems.length})</div>
    ${areaItems.length === 0
      ? '<p class="g-sub">Ingen varer registreret i dette område endnu.</p>'
      : `<ul class="g-list">
          ${areaItems.map((it) => `
            <li class="g-row">
              ${it.photo ? `<img class="item-thumb" src="${esc(it.photo)}" alt="${esc(it.name)}">` : ""}
              <div class="g-main">
                <div class="g-ttl">${esc(it.name)}</div>
                <div class="g-sub tnum">
                  ${esc(it.count)} stk. · ${formatDa(it.amount)} ${esc(it.unit)}
                  ${it.expiryDate ? ` · Udløber ${esc(formatShortDateDa(it.expiryDate))}` : ""}
                  ${it.location ? ` · ${esc(it.location)}` : ""}
                </div>
              </div>
              <div class="g-actions">
                <button type="button" class="btn-glass" data-used-item="${esc(it.id)}">Brugt</button>
                <button type="button" class="btn-glass" data-edit-item="${esc(it.id)}">Redigér</button>
              </div>
            </li>
          `).join("")}
        </ul>`
    }

    <div class="btn-row" style="margin-top:8px">
      <button type="button" class="btn-primary" id="btn-area-add">Tilføj vare i ${esc(area.name.toLowerCase())}</button>
    </div>
  `, (body) => {
    body.querySelectorAll("[data-toggle-check]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const id = btn.dataset.toggleCheck;
        const next = { ...(ui.state.manualChecks || {}) };
        next[id] = !next[id];
        await saveManualChecks(next);
        await reloadState();
        openAreaModal(areaId);
      });
    });

    body.querySelectorAll("[data-used-item]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        await handleMarkUsed(btn.dataset.usedItem);
        openAreaModal(areaId);
      });
    });

    body.querySelectorAll("[data-edit-item]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const item = ui.state.inventory.find((i) => i.id === btn.dataset.editItem);
        if (item) openItemModal(item);
      });
    });

    body.querySelector("#btn-area-add").addEventListener("click", () => {
      const defaultChecklist = area.rows[0]?.id || "";
      const defaultUnit = areaId === "vand" ? "L" : areaId === "betaling" ? "kr" : "stk";
      openItemModal({ category: areaId, checklistId: defaultChecklist, unit: defaultUnit });
    });
  });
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
                  <span class="g-sub" style="display:block">${esc(item.reason)}</span>
                </span>
              </label>
              <div class="g-actions">
                <button type="button" class="btn-glass" data-shop-to-inv="${esc(item.id)}">Til lager</button>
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
            name: found.title.replace(/^Erstat:s*/, ""),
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
function renderPlaner() {
  const { settings, inventory, manualChecks } = ui.state;
  const region = getRegionById(settings.region);
  const evaluation = evaluateChecklist(inventory, manualChecks, settings, settings.targetDays);
  const plan = ACTION_PLANS.find((p) => p.id === ui.activePlanId) || ACTION_PLANS[0];
  const linkedRows = evaluation.rows.filter((r) => plan.linkedChecklistIds.includes(r.id));

  const fmtStep = (text) => esc(text.replaceAll("{RADIO}", region.primaryRadio));

  mainEl.innerHTML = `
    <div class="stack">
      <header class="page-head">
        <h1 class="page-title">Handleplaner</h1>
        <span class="page-action">${esc(region.shortName)}</span>
      </header>

      <div class="plan-pills" role="tablist" aria-label="Vælg krisescenarie">
        ${ACTION_PLANS.map((p) => `
          <button type="button" class="plan-pill ${p.id === plan.id ? "on" : ""}" data-plan="${esc(p.id)}" role="tab" aria-selected="${p.id === plan.id}">
            <strong>${esc(p.title)}</strong>
            <span>${esc(p.subtitle)}</span>
          </button>
        `).join("")}
      </div>

      <section class="glass card-pad">
        <div class="phase-label urgent">Gør nu</div>
        <ol class="phase-list">
          ${plan.now.map((s) => `<li>${fmtStep(s)}</li>`).join("")}
        </ol>
      </section>

      <section class="glass card-pad">
        <div class="phase-label">Den første time</div>
        <ol class="phase-list">
          ${plan.firstHour.map((s) => `<li>${fmtStep(s)}</li>`).join("")}
        </ol>
      </section>

      <section class="glass card-pad">
        <div class="phase-label">De første 3 døgn</div>
        <ol class="phase-list">
          ${plan.threeDays.map((s) => `<li>${fmtStep(s)}</li>`).join("")}
        </ol>
        <div class="source-note">Kilde: ${esc(plan.source)}</div>
      </section>

      <section class="glass card-pad">
        <div class="phase-label">Relevant udstyr fra dit forråd</div>
        <ul class="g-list">
          ${linkedRows.map((row) => `
            <li class="g-row">
              <div class="g-main">
                <div class="g-ttl">${esc(row.title)}</div>
                <div class="g-sub" style="color:${row.covered ? "var(--sage)" : "var(--warm)"}">${esc(row.statusText)}</div>
                ${row.linkedItems.length > 0 ? `<div class="g-sub">Placering: ${esc(row.linkedItems.map((i) => i.location || i.name).join(", "))}</div>` : ""}
              </div>
              <button type="button" class="btn-glass" data-go-area="${esc(row.category)}">Se</button>
            </li>
          `).join("")}
        </ul>
      </section>
    </div>
  `;

  mainEl.querySelectorAll("[data-plan]").forEach((btn) => {
    btn.addEventListener("click", () => {
      ui.activePlanId = btn.dataset.plan;
      renderPlaner();
    });
  });

  mainEl.querySelectorAll("[data-go-area]").forEach((btn) => {
    btn.addEventListener("click", () => {
      ui.tab = "forraad";
      render();
      openAreaModal(btn.dataset.goArea);
    });
  });
}

// ============================================================
// TAB 4: KONTAKTER
// ============================================================
function renderKontakter() {
  const { settings, contacts } = ui.state;
  const region = getRegionById(settings.region);
  const showAll = ui.contactsViewMode === "hele_landet";
  const fmRows = showAll ? DR_FM_TABLE : DR_FM_TABLE.filter((r) => r.regionId === region.id);

  const regionalRowsHtml = showAll
    ? REGIONS.map((r) => `
        <li class="g-row">
          <div class="g-main">
            <div class="g-ttl">${esc(r.laegevagtLabel)}</div>
            <div class="g-sub">${esc(r.name)}</div>
          </div>
          <a class="call-chip" href="tel:${esc(r.laegevagtTel)}">${esc(r.laegevagtNumber)}</a>
        </li>
      `).join("")
    : `
        <li class="g-row">
          <div class="g-main">
            <div class="g-ttl">${esc(region.laegevagtLabel)}</div>
            <div class="g-sub">Uden for egen læges åbningstid</div>
          </div>
          <a class="call-chip" href="tel:${esc(region.laegevagtTel)}">${esc(region.laegevagtNumber)}</a>
        </li>
      `;

  mainEl.innerHTML = `
    <div class="stack">
      <header class="page-head">
        <h1 class="page-title">Kontakter</h1>
        <button type="button" class="page-action" id="btn-open-settings">Indstillinger</button>
      </header>

      <div class="seg" role="group" aria-label="Visningsomfang">
        <button type="button" class="${!showAll ? "on" : ""}" id="btn-view-region" aria-pressed="${!showAll}">${esc(region.shortName)}</button>
        <button type="button" class="${showAll ? "on" : ""}" id="btn-view-all" aria-pressed="${showAll}">Hele landet</button>
      </div>

      <section class="glass card-pad">
        <div class="lbl">Faste nødnumre</div>
        <ul class="g-list">
          ${NATIONAL_NUMBERS.map((n) => `
            <li class="g-row">
              <div class="g-main">
                <div class="g-ttl">${esc(n.name)}</div>
                <div class="g-sub">${esc(n.desc)}</div>
              </div>
              <a class="call-chip ${n.id === "112" ? "em" : ""}" href="tel:${esc(n.tel)}">${esc(n.number)}</a>
            </li>
          `).join("")}
          ${regionalRowsHtml}
        </ul>
      </section>

      <section class="glass card-pad">
        <div class="f-sum" style="margin:0 0 8px">
          <span class="lbl">Egne kontakter og mødested</span>
          <button type="button" class="txt-btn" id="btn-add-contact" style="min-height:36px">Tilføj</button>
        </div>

        <div class="field" style="margin-bottom:10px">
          <label for="meeting-place">Aftalt mødested uden mobilnet</label>
          <div class="btn-row">
            <input type="text" id="meeting-place" class="input" placeholder="Fx forældres adresse" value="${esc(settings.meetingPlace || "")}" style="flex:1 1 180px">
            <button type="button" class="btn-w" id="btn-save-meeting">Gem</button>
          </div>
        </div>

        ${contacts.length === 0
          ? '<p class="g-sub">Ingen egne kontakter gemt endnu.</p>'
          : `<ul class="g-list">
              ${contacts.map((c) => `
                <li class="g-row">
                  <div class="g-main">
                    <div class="g-ttl">${esc(c.name)}</div>
                    <div class="g-sub">${esc(c.relation || "")}${c.phone ? ` · ${esc(c.phone)}` : ""}</div>
                  </div>
                  <div class="g-actions">
                    ${c.phone ? `<a class="call-chip" href="tel:${esc(c.phone.replace(/s+/g, ""))}">Ring</a>` : ""}
                    <button type="button" class="btn-glass btn-danger-txt" data-del-contact="${esc(c.id)}">Slet</button>
                  </div>
                </li>
              `).join("")}
            </ul>`
        }
      </section>

      <section class="glass card-pad" id="radio-section">
        <div class="f-sum" style="margin:0 0 4px">
          <span class="lbl">Officiel radio · ${showAll ? "Hele landet" : esc(region.shortName)}</span>
          <button type="button" class="txt-btn" id="btn-geo-region" style="min-height:36px;font-size:13px">Foreslå fra placering</button>
        </div>
        <p class="g-sub">${esc(RADIO_INFO.summary)}</p>
        <table class="fm-table">
          <thead>
            <tr>
              <th>Distrikt</th>
              <th>Sender</th>
              <th>P4 FM</th>
            </tr>
          </thead>
          <tbody>
            ${fmRows.map((row) => `
              <tr>
                <td>${esc(row.district)}</td>
                <td>${esc(row.sender)}</td>
                <td><strong>${esc(row.p4)} MHz</strong></td>
              </tr>
            `).join("")}
          </tbody>
        </table>
        <div class="source-note">Kilde: ${esc(RADIO_INFO.source)}</div>
      </section>

      <section class="glass card-pad">
        <div class="lbl">Varslingssirener</div>
        <ul class="g-list">
          ${RADIO_INFO.sirens.map((s) => `
            <li class="g-row">
              <div class="g-main">
                <div class="g-ttl">${esc(s.name)}</div>
                <div class="g-sub">${esc(s.sound)}</div>
                <div class="g-sub" style="color:#FFFFFF;margin-top:4px">${esc(s.action)}</div>
              </div>
            </li>
          `).join("")}
        </ul>
        <div class="source-note">Kilde: ${esc(RADIO_INFO.sirenSource)}</div>
      </section>

      <section class="glass card-pad">
        <div class="lbl">Beskyttelsesrum</div>
        <p class="g-sub" style="margin-top:8px">${esc(SHELTER_INFO.summary)}</p>
        <p class="g-sub">${esc(SHELTER_INFO.localNote)}</p>
        <ul class="g-list">
          ${SHELTER_INFO.links.map((l) => `
            <li class="g-row">
              <a class="g-ttl" href="${esc(l.url)}" target="_blank" rel="noopener" style="text-decoration:underline;text-underline-offset:3px">${esc(l.label)}</a>
            </li>
          `).join("")}
        </ul>
        <div class="source-note">Kilde: ${esc(SHELTER_INFO.source)}</div>
      </section>
    </div>
  `;

  document.getElementById("btn-open-settings").addEventListener("click", openSettingsModal);
  document.getElementById("btn-view-region").addEventListener("click", () => {
    ui.contactsViewMode = "region";
    renderKontakter();
  });
  document.getElementById("btn-view-all").addEventListener("click", () => {
    ui.contactsViewMode = "hele_landet";
    renderKontakter();
  });
  document.getElementById("btn-save-meeting").addEventListener("click", async () => {
    const val = document.getElementById("meeting-place").value.trim();
    await saveSettings({ ...ui.state.settings, meetingPlace: val });
    await reloadState(false);
    showToast("Mødested gemt lokalt.");
  });
  document.getElementById("btn-add-contact").addEventListener("click", openContactModal);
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

  mainEl.querySelectorAll("[data-del-contact]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      await deleteContact(btn.dataset.delContact);
      await reloadState();
      showToast("Kontakt slettet.");
    });
  });
}

// ============================================================
// MODALS: SCANNER, ITEM, CONTACT, SETTINGS, MONTHLY CHECK
// ============================================================
function openScannerModal() {
  openModal("Scan vare", `
    <p class="g-sub">Scan stregkode med kameraet, eller indtast den manuelt. Kendte varer findes lokalt selv offline.</p>
    <div id="scanner-reader" class="scanner-box"></div>
    <div id="scanner-status" class="g-sub">Starter kamera...</div>
    <form id="manual-barcode-form" class="btn-row">
      <input type="text" id="manual-barcode-input" class="input tnum" inputmode="numeric" placeholder="Indtast stregkode" style="flex:1 1 160px">
      <button type="submit" class="btn-w">Slå op</button>
    </form>
    <button type="button" class="btn-glass" id="btn-scanner-manual">Tilføj vare uden stregkode</button>
  `, (body) => {
    const statusEl = body.querySelector("#scanner-status");
    let handled = false;

    async function handleBarcode(code) {
      if (handled) return;
      const clean = String(code || "").trim();
      if (!clean) return;
      handled = true;
      if (ui.activeScanner) {
        try { await ui.activeScanner.stop(); } catch (_) {}
        ui.activeScanner = null;
      }
      statusEl.textContent = `Slår ${clean} op...`;

      const cached = await getBarcodeEntry(clean);
      if (cached) {
        openItemModal({ ...cached, barcode: clean, id: undefined });
        return;
      }

      if (navigator.onLine) {
        const found = await lookupOpenFoodFacts(clean);
        if (found) {
          let photo = null;
          if (found.imageUrl) {
            photo = await fetchImageAsDataUrl(found.imageUrl).catch(() => null);
          }
          openItemModal({
            barcode: clean,
            name: found.name || "",
            category: found.category || "mad",
            amount: found.amount || 1,
            unit: found.unit || "stk",
            photo,
          });
          return;
        }
      }

      openItemModal({ barcode: clean, category: "mad" });
    }

    body.querySelector("#manual-barcode-form").addEventListener("submit", (e) => {
      e.preventDefault();
      handleBarcode(body.querySelector("#manual-barcode-input").value);
    });

    body.querySelector("#btn-scanner-manual").addEventListener("click", () => {
      openItemModal({ category: "mad" });
    });

    if (typeof window.Html5Qrcode === "function") {
      const scanner = new window.Html5Qrcode("scanner-reader");
      ui.activeScanner = scanner;
      scanner
        .start(
          { facingMode: "environment" },
          { fps: 10, qrbox: { width: 220, height: 120 } },
          (decoded) => handleBarcode(decoded),
          () => {}
        )
        .then(() => {
          statusEl.textContent = "Hold stregkoden inden for rammen.";
        })
        .catch(() => {
          statusEl.textContent = "Kamera ikke tilgængeligt. Indtast stregkoden eller tilføj manuelt.";
        });
    } else {
      statusEl.textContent = "Stregkodescanner indlæses — du kan også indtaste stregkoden manuelt.";
    }
  });
}

function openItemModal(initial = {}) {
  const isEdit = Boolean(initial.id);
  const categories = CATEGORIES.filter((c) => !c.petsOnly || ui.state.settings.hasPets);
  const activeChecklist = CHECKLIST_ITEMS.filter((c) => !c.petsOnly || ui.state.settings.hasPets);
  let photoData = initial.photo || null;

  openModal(isEdit ? "Redigér vare" : "Tilføj vare", `
    <form id="item-form" class="stack">
      <div class="field">
        <label for="f-name">Navn</label>
        <input type="text" id="f-name" class="input" required placeholder="Fx Kildevand 2 L" value="${esc(initial.name || "")}">
      </div>
      <div class="field-grid">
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
      <div class="field-grid">
        <div class="field">
          <label for="f-count">Antal (stk.)</label>
          <input type="number" id="f-count" class="input tnum" min="1" step="1" required value="${esc(initial.count ?? 1)}">
        </div>
        <div class="field">
          <label for="f-expiry">Udløbsdato (valgfri)</label>
          <input type="date" id="f-expiry" class="input tnum" value="${esc(initial.expiryDate || "")}">
        </div>
      </div>
      <div class="field-grid">
        <div class="field">
          <label for="f-amount">Mængde pr. stk.</label>
          <input type="number" id="f-amount" class="input tnum" min="0" step="any" required value="${esc(initial.amount ?? 1)}">
        </div>
        <div class="field">
          <label for="f-unit">Enhed</label>
          <select id="f-unit" class="select">
            <option value="stk" ${initial.unit === "stk" ? "selected" : ""}>stk.</option>
            <option value="L" ${initial.unit === "L" ? "selected" : ""}>Liter (L)</option>
            <option value="ml" ${initial.unit === "ml" ? "selected" : ""}>Milliliter (ml)</option>
            <option value="kcal" ${initial.unit === "kcal" ? "selected" : ""}>kcal (2.000/døgn)</option>
            <option value="doegn" ${initial.unit === "doegn" ? "selected" : ""}>Døgn mad</option>
            <option value="g" ${initial.unit === "g" ? "selected" : ""}>Gram (g)</option>
            <option value="kg" ${initial.unit === "kg" ? "selected" : ""}>Kilogram (kg)</option>
            <option value="kr" ${initial.unit === "kr" ? "selected" : ""}>Kroner (kr.)</option>
          </select>
        </div>
      </div>
      <div class="field">
        <label for="f-location">Placering (fx kælder, hylde 2)</label>
        <input type="text" id="f-location" class="input" value="${esc(initial.location || "")}">
      </div>
      <div class="field">
        <label for="f-photo">Foto (gemmes kun lokalt)</label>
        <input type="file" id="f-photo" class="input" accept="image/*" capture="environment">
        <div id="photo-preview">${photoData ? `<img class="item-thumb" src="${esc(photoData)}" alt="Valgt foto">` : ""}</div>
      </div>
      <div class="btn-row">
        <button type="submit" class="btn-primary">${isEdit ? "Gem ændringer" : "Gem vare"}</button>
        ${isEdit ? '<button type="button" class="btn-glass" id="btn-item-used">Markér brugt</button>' : ""}
        ${isEdit ? '<button type="button" class="btn-glass btn-danger-txt" id="btn-item-del">Slet vare</button>' : ""}
      </div>
    </form>
  `, (body) => {
    body.querySelector("#f-photo").addEventListener("change", async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      photoData = await downscaleImageFile(file);
      body.querySelector("#photo-preview").innerHTML = `<img class="item-thumb" src="${esc(photoData)}" alt="Valgt foto">`;
    });

    body.querySelector("#item-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const item = {
        id: initial.id || uid(),
        barcode: initial.barcode || "",
        name: body.querySelector("#f-name").value.trim(),
        category: body.querySelector("#f-cat").value,
        checklistId: body.querySelector("#f-check").value,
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
      await reloadState();
      showToast(isEdit ? "Vare opdateret." : "Vare gemt i forråd.");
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
        await deleteInventoryItem(initial.id);
        closeModal();
        await reloadState();
        showToast("Vare slettet.");
      });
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

  openModal("Indstillinger", `
    <form id="settings-form" class="stack">
      <div class="field">
        <label for="s-persons">Antal personer i husstanden</label>
        <input type="number" id="s-persons" class="input tnum" min="1" max="20" value="${esc(settings.persons)}">
      </div>
      <label class="check-row">
        <input type="checkbox" id="s-pets" ${settings.hasPets ? "checked" : ""}>
        <span>Jeg har kæledyr (tilføjer vand og foder til forråd)</span>
      </label>
      <button type="submit" class="btn-primary">Gem indstillinger</button>
    </form>

    <div class="stack" style="border-top:1px solid var(--hairline);padding-top:14px">
      <div class="lbl">Månedligt tjek</div>
      <p class="g-sub">Sidst gennemført: <span class="tnum">${esc(settings.lastMonthlyCheck || "Ikke udført endnu")}</span>${due ? " · Tid til tjek" : ""}</p>
      <button type="button" class="btn-glass" id="btn-run-monthly">Åbn månedlig gennemgang</button>
    </div>

    <div class="stack" style="border-top:1px solid var(--hairline);padding-top:14px">
      <div class="lbl">Sikkerhedskopi (JSON)</div>
      <p class="g-sub">Alle data og fotos gemmes kun lokalt på din enhed. Region vælges direkte på Hjem.</p>
      <div class="btn-row">
        <button type="button" class="btn-glass" id="btn-export-backup">Eksportér backup</button>
        <label class="btn-glass" style="cursor:pointer">
          Importér backup
          <input type="file" id="input-import-backup" accept="application/json,.json" hidden>
        </label>
      </div>
      <div class="source-note">Beredt v${APP_VERSION}. Baseret på "Forberedt på kriser" (Styrelsen for Samfundssikkerhed, 2026).</div>
    </div>
  `, (body) => {
    body.querySelector("#settings-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      await saveSettings({
        ...ui.state.settings,
        persons: Math.max(1, Number(body.querySelector("#s-persons").value) || 1),
        hasPets: body.querySelector("#s-pets").checked,
      });
      closeModal();
      await reloadState();
      showToast("Indstillinger gemt.");
    });

    body.querySelector("#btn-run-monthly").addEventListener("click", openMonthlyCheckModal);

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
  });
}

function openMonthlyCheckModal() {
  openModal("Månedligt tjek", `
    <p class="g-sub">En hurtig 2-minutters gennemgang holder dit beredskab klar:</p>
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
      ui.tab = btn.dataset.tab;
      render();
      window.scrollTo({ top: 0 });
    });
  });

  regionBackdrop.addEventListener("click", closeRegionMenu);

  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (ui.regionMenuOpen) closeRegionMenu();
      else if (!modalRoot.hidden) closeModal();
    }
  });

  window.addEventListener("online", updateOnlineBadge);
  window.addEventListener("offline", updateOnlineBadge);
}

async function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) return;
  try {
    const reg = await navigator.serviceWorker.register("./sw.js");
    reg.update().catch(() => {});
  } catch (_) {}
}

async function init() {
  updateOnlineBadge();
  bindShellEvents();
  await reloadState();
  registerServiceWorker();
}

init();
