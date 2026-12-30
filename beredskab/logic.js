// Ren forretningslogik (bruges både i browseren og i Node-tests)
import { CHECKLIST_ITEMS, ESTIMATES, REGIONS, KCAL_ESTIMATES, KNOWN_BARCODES } from "./data.js";

export function getRegionById(regionId) {
  return REGIONS.find((r) => r.id === regionId) || REGIONS[0];
}

export function findNearestRegion(lat, lon) {
  let best = REGIONS[0];
  let bestDist = Infinity;
  const toRad = (deg) => (deg * Math.PI) / 180;
  for (const r of REGIONS) {
    const dLat = toRad(r.lat - lat);
    const dLon = toRad(r.lon - lon);
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat)) * Math.cos(toRad(r.lat)) * Math.sin(dLon / 2) ** 2;
    const dist = 2 * 6371 * Math.asin(Math.sqrt(a));
    if (dist < bestDist) {
      bestDist = dist;
      best = r;
    }
  }
  return best;
}

export function getActiveChecklist(settings) {
  const hasPets = Boolean(settings?.hasPets);
  return CHECKLIST_ITEMS.filter((item) => !item.petsOnly || hasPets);
}

export function getWaterTargetLiters(settings, days) {
  const persons = Math.max(1, Number(settings?.persons) || 1);
  return persons * 3 * days;
}

export function getFoodTargetKcal(settings, days) {
  const persons = Math.max(1, Number(settings?.persons) || 1);
  return persons * ESTIMATES.kcalPerPersonPerDay * days;
}

export function getCashTargetDkk(settings, days) {
  const persons = Math.max(1, Number(settings?.persons) || 1);
  const perPerson = days >= 7 ? ESTIMATES.cashPerPerson7Days : ESTIMATES.cashPerPerson3Days;
  return persons * perPerson;
}

export function parseDateISO(str) {
  if (!str || typeof str !== "string") return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(str.trim());
  if (!m) return null;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return Number.isNaN(d.getTime()) ? null : d;
}

export function daysUntilExpiry(expiryDate, nowDate = new Date()) {
  const exp = parseDateISO(expiryDate);
  if (!exp) return null;
  const todayUtc = Date.UTC(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate());
  return Math.floor((exp.getTime() - todayUtc) / 86400000);
}

export function computeStockTotals(inventory, settings, days, nowDate = new Date()) {
  const persons = Math.max(1, Number(settings?.persons) || 1);
  const waterTargetL = getWaterTargetLiters(settings, days);
  const foodTargetKcal = getFoodTargetKcal(settings, days);
  const cashTargetDkk = getCashTargetDkk(settings, days);

  let waterLiters = 0;
  let foodKcal = 0;
  let foodDaysDirect = 0;
  let foodUsesEstimate = false;
  let cashDkk = 0;

  for (const item of inventory || []) {
    const count = Math.max(0, Number(item.count) || 0);
    if (count <= 0) continue;
    const expDays = daysUntilExpiry(item.expiryDate, nowDate);
    if (expDays !== null && expDays < 0) continue;

    const amount = Math.max(0, Number(item.amount) || 0);
    const unit = item.unit || "stk";

    if (classifyStockItem(item).section === "drikke") waterLiters += fluidLitersForItem(item) * count;

    if (hasKcal(item) || (isDrinkingWater(item) && volumeLiters(item) === null)) {
      const place = classifyStockItem(item);
      if (place.section === "drikke" && isDrinkingWater(item)) { /* Væske er talt ovenfor. */ }
      else if (place.section !== "udstyr") {
        foodKcal += itemKcal(item) * count;
        if (item.kcalSource !== "OFF") foodUsesEstimate = true;
      }
    } else if (classifyStockItem(item).section === "drikke" || isDrinkingWater(item)) {
      // Væske er talt ovenfor.
    } else if ((item.category === "vand" || item.checklistId === "vand_drikkevand")) {
      if (unit === "L") waterLiters += amount * count;
      else if (unit === "ml") waterLiters += (amount / 1000) * count;
    }

    const calculated = hasKcal(item) || (isDrinkingWater(item) && volumeLiters(item) === null);
    if (calculated || isDrinkingWater(item)) {
      // Allerede medregnet ovenfor.
    } else if (classifyStockItem(item).section === "drikke") {
      // Gemte ældre drikkevarer klassificeres uden at ændre deres øvrige felter.
      if (item.unit === "kcal") foodKcal += amount * count;
    } else if (item.category === "mad" || item.checklistId === "mad_lager") {
      if (unit === "kcal") {
        foodKcal += amount * count;
        foodUsesEstimate = true;
      } else if (unit === "doegn") {
        foodDaysDirect += amount * count;
      } else if (unit === "g") {
        foodDaysDirect += ((amount * count) / 1200) / persons;
        foodUsesEstimate = true;
      } else if (unit === "kg") {
        foodDaysDirect += ((amount * count) / 1.2) / persons;
        foodUsesEstimate = true;
      } else {
        foodKcal += estimateItemKcal(item) * count;
        foodUsesEstimate = true;
      }
    }

    if (item.checklistId === "betaling_kontanter" && unit === "kr") {
      cashDkk += amount * count;
    }
  }

  const foodDaysFromKcal = foodKcal / (persons * ESTIMATES.kcalPerPersonPerDay);
  const foodDays = Number((foodDaysFromKcal + foodDaysDirect).toFixed(2));

  return {
    waterLiters: Number(waterLiters.toFixed(2)),
    waterTargetL,
    waterRatio: Math.min(1, waterTargetL > 0 ? waterLiters / waterTargetL : 0),
    foodDays,
    foodTargetDays: days,
    foodKcal: Math.round(foodKcal),
    foodTargetKcal,
    foodRatio: Math.min(1, days > 0 ? foodDays / days : 0),
    foodUsesEstimate: foodUsesEstimate || foodKcal > 0,
    cashDkk: Math.round(cashDkk),
    cashTargetDkk,
    cashRatio: Math.min(1, cashTargetDkk > 0 ? cashDkk / cashTargetDkk : 0),
  };
}

export function evaluateChecklist(inventory, manualChecks, settings, days, nowDate = new Date()) {
  const active = getActiveChecklist(settings);
  const totals = computeStockTotals(inventory, settings, days, nowDate);
  const manual = manualChecks || {};

  const validItems = (inventory || []).filter((it) => {
    if ((Number(it.count) || 0) <= 0) return false;
    const exp = daysUntilExpiry(it.expiryDate, nowDate);
    return exp === null || exp >= 0;
  });

  const rows = active.map((entry) => {
    const linked = validItems.filter((it) => it.checklistId === entry.id);
    const isManual = Boolean(manual[entry.id]);

    let progress = 0;
    let covered = false;
    let autoCovered = false;
    let statusText = "Mangler";

    if (entry.kind === "water") {
      progress = totals.waterRatio;
      autoCovered = totals.waterLiters >= totals.waterTargetL;
      covered = autoCovered || isManual;
      statusText = `${formatDa(totals.waterLiters)} af ${formatDa(totals.waterTargetL)} L`;
    } else if (entry.kind === "food") {
      progress = totals.foodRatio;
      autoCovered = totals.foodDays >= days;
      covered = autoCovered || isManual;
      statusText = `${formatDa(totals.foodDays)} af ${days} døgn`;
    } else if (entry.kind === "cash") {
      progress = totals.cashRatio;
      autoCovered = totals.cashDkk >= totals.cashTargetDkk || linked.length > 0;
      covered = autoCovered || isManual;
      statusText = totals.cashDkk > 0
        ? `${totals.cashDkk} af ${totals.cashTargetDkk} kr.`
        : (covered ? "Dækket" : `Mål: ${totals.cashTargetDkk} kr.`);
    } else {
      autoCovered = linked.length > 0;
      covered = autoCovered || isManual;
      progress = covered ? 1 : 0;
      statusText = autoCovered
        ? `På lager (${linked.reduce((s, i) => s + (Number(i.count) || 0), 0)} stk.)`
        : (isManual ? "Afkrydset manuelt" : "Mangler");
    }

    return {
      ...entry,
      linkedItems: linked,
      isManual,
      autoCovered,
      covered,
      progress: covered ? 1 : progress,
      statusText,
    };
  });

  const scoreSum = rows.reduce((acc, r) => acc + r.progress, 0);
  const readinessScore = rows.length > 0 ? Math.round((scoreSum / rows.length) * 100) : 0;

  const gaps = rows
    .filter((r) => !r.covered)
    .sort((a, b) => a.priority - b.priority || a.progress - b.progress);

  return {
    rows,
    totals,
    readinessScore,
    topGaps: gaps.slice(0, 3),
    allGaps: gaps,
  };
}

export function getExpiryWatch(inventory, nowDate = new Date(), windowDays = 30) {
  const expired = [];
  const expiringSoon = [];
  for (const item of inventory || []) {
    if ((Number(item.count) || 0) <= 0) continue;
    const d = daysUntilExpiry(item.expiryDate, nowDate);
    if (d === null) continue;
    if (d < 0) expired.push({ ...item, daysLeft: d });
    else if (d <= windowDays) expiringSoon.push({ ...item, daysLeft: d });
  }
  expired.sort((a, b) => a.daysLeft - b.daysLeft);
  expiringSoon.sort((a, b) => a.daysLeft - b.daysLeft);
  return { expired, expiringSoon };
}

export function buildShoppingList(inventory, manualChecks, shoppingExtra, settings, days, nowDate = new Date()) {
  const evaluation = evaluateChecklist(inventory, manualChecks, settings, days, nowDate);
  const expiry = getExpiryWatch(inventory, nowDate, 30);
  const list = [];
  const seenKeys = new Set();

  for (const gap of evaluation.allGaps) {
    let label = gap.title;
    if (gap.kind === "water") {
      const missingL = Math.max(0, Number((evaluation.totals.waterTargetL - evaluation.totals.waterLiters).toFixed(1)));
      label = `Væske — mangler ${formatDa(missingL)} L`;
    } else if (gap.kind === "food") {
      const missingDays = Math.max(0, Number((days - evaluation.totals.foodDays).toFixed(1)));
      label = `Langtidsholdbar mad — mangler ca. ${formatDa(missingDays)} døgn`;
    } else if (gap.kind === "cash") {
      const missingKr = Math.max(0, evaluation.totals.cashTargetDkk - evaluation.totals.cashDkk);
      label = `Kontanter i små sedler/mønter — mangler ${missingKr} kr.`;
    }
    const key = `gap:${gap.id}`;
    seenKeys.add(key);
    list.push({
      id: key,
      sourceType: "gap",
      checklistId: gap.id,
      category: gap.category,
      title: label,
      reason: gap.priority === 1 ? "Vigtig mangel" : "Mangler på tjeklisten",
      checked: false,
    });
  }

  for (const exp of expiry.expired) {
    const key = `expired:${exp.id}`;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    list.push({
      id: key,
      sourceType: "expired",
      itemId: exp.id,
      checklistId: exp.checklistId || "",
      category: exp.category || "mad",
      title: `Erstat: ${exp.name}`,
      reason: `Udløbet ${exp.expiryDate}`,
      checked: false,
    });
  }

  for (const extra of shoppingExtra || []) {
    list.push({
      id: extra.id,
      sourceType: extra.sourceType || "manual",
      checklistId: extra.checklistId || "",
      category: extra.category || "mad",
      title: extra.title,
      reason: extra.reason || "Tilføjet manuelt",
      checked: Boolean(extra.checked),
    });
  }

  return list;
}

export function isMonthlyCheckDue(lastCheckISO, nowDate = new Date()) {
  const currentMonth = `${nowDate.getFullYear()}-${String(nowDate.getMonth() + 1).padStart(2, "0")}`;
  if (!lastCheckISO) return true;
  return String(lastCheckISO).slice(0, 7) !== currentMonth;
}

export function validateBackupPayload(payload) {
  if (!payload || typeof payload !== "object") {
    throw new Error("Ugyldig backup-fil: ikke et JSON-objekt.");
  }
  if (payload.app !== "beredskab") {
    throw new Error("Ugyldig backup-fil: mangler app-identifikation.");
  }
  const requiredArrays = ["inventory", "barcodeCatalogue", "contacts", "shoppingExtra"];
  for (const key of requiredArrays) {
    if (!Array.isArray(payload[key])) {
      throw new Error(`Ugyldig backup-fil: '${key}' skal være en liste.`);
    }
  }
  if (!payload.settings || typeof payload.settings !== "object") {
    throw new Error("Ugyldig backup-fil: mangler indstillinger.");
  }
  const validRegions = new Set(REGIONS.map((r) => r.id));
  return {
    app: "beredskab",
    version: payload.version || "1.0.0",
    exportedAt: payload.exportedAt || new Date().toISOString(),
    settings: {
      persons: Math.max(1, Number(payload.settings.persons) || 1),
      hasPets: Boolean(payload.settings.hasPets),
      targetDays: Number(payload.settings.targetDays) === 7 ? 7 : 3,
      region: validRegions.has(payload.settings.region) ? payload.settings.region : "nordjylland",
      meetingPlace: String(payload.settings.meetingPlace || ""),
      lastMonthlyCheck: payload.settings.lastMonthlyCheck || null,
    },
    inventory: payload.inventory,
    barcodeCatalogue: payload.barcodeCatalogue,
    contacts: payload.contacts,
    manualChecks: payload.manualChecks && typeof payload.manualChecks === "object" ? payload.manualChecks : {},
    shoppingExtra: payload.shoppingExtra,
    shoppingChecked: payload.shoppingChecked && typeof payload.shoppingChecked === "object" ? payload.shoppingChecked : {},
  };
}

export function formatDa(num) {
  const n = Number(num) || 0;
  return Number.isInteger(n) ? String(n) : n.toFixed(1).replace(".", ",");
}


export function normalizeRegionId(regionId) {
  if (typeof regionId === "string" && REGIONS.some((r) => r.id === regionId)) {
    return regionId;
  }
  return "nordjylland";
}

const REGION_FM_SUMMARY = {
  nordjylland: { radioLabel: "DR P4 Nordjylland · FM", radioFreq: "98,1 MHz", doctorLabel: "Lægevagten" },
  midtjylland: { radioLabel: "DR P4 Østjylland · FM", radioFreq: "95,9 MHz", doctorLabel: "Lægevagten" },
  syddanmark: { radioLabel: "DR P4 Trekanten · FM", radioFreq: "94,0 MHz", doctorLabel: "Lægevagten" },
  sjaelland: { radioLabel: "DR P4 Sjælland · FM", radioFreq: "97,5 MHz", doctorLabel: "Lægevagten" },
  hovedstaden: { radioLabel: "DR P4 København · FM", radioFreq: "96,5 MHz", doctorLabel: "Akuttelefonen" },
};

export function getRegionEmergencyInfo(regionId) {
  const region = getRegionById(normalizeRegionId(regionId));
  const fm = REGION_FM_SUMMARY[region.id] || REGION_FM_SUMMARY.nordjylland;
  return {
    region,
    doctorLabel: fm.doctorLabel,
    doctorNumber: region.laegevagtNumber,
    doctorTel: region.laegevagtTel,
    radioLabel: fm.radioLabel,
    radioFreq: fm.radioFreq,
  };
}

const NEXT_STEP_COPY = {
  vand_drikkevand: { title: "Skaf mere væske", reason: "3 liter pr. person pr. døgn" },
  mad_lager: { title: "Fyld op med mad", reason: "Langtidsholdbar mad uden køl" },
  komm_radio: { title: "Køb en FM-radio", reason: "Officielle meldinger uden internet" },
  medicin_foerstehjaelp: { title: "Skaf førstehjælpskasse", reason: "Plastre, forbindinger og desinfektion" },
  medicin_fast: { title: "Sikre fast medicin", reason: "Mindst 7 døgns lager" },
  stroem_powerbank: { title: "Oplad en powerbank", reason: "Strøm til mobilen ved strømsvigt" },
  stroem_lommelygte: { title: "Skaf en lommelygte", reason: "Sikkert lys uden stearinlys" },
  varme_taepper: { title: "Tjek tæpper og varmt tøj", reason: "Holder varmen hvis fjernvarmen ryger" },
  betaling_kontanter: { title: "Hæv kontanter", reason: "Små sedler og mønter uden betalingskort" },
  hygiejne_toiletpapir: { title: "Læg toiletpapir på lager", reason: "Nødvendigt ved længere afbrydelse" },
  hygiejne_desinfektion: { title: "Skaf håndsprit", reason: "Hygiejne uden rindende vand" },
  dyr_foder: { title: "Skaf vand og foder til dyr", reason: "Til hele beredskabsperioden" },
};

export function getNextStep(inventory, manualChecks, settings, days, nowDate = new Date()) {
  const evaluation = evaluateChecklist(inventory, manualChecks, settings, days, nowDate);
  const missing = evaluation.rows.filter((r) => !r.covered);
  if (missing.length === 0) return null;

  // Sort by highest potential readiness gain (1 - progress) descending,
  // then priority ascending, then essential descending.
  const ranked = [...missing].sort((a, b) => {
    const gainDiff = (1 - b.progress) - (1 - a.progress);
    if (Math.abs(gainDiff) > 0.001) return gainDiff;
    if (a.priority !== b.priority) return a.priority - b.priority;
    return Number(Boolean(b.essential)) - Number(Boolean(a.essential));
  });

  const best = ranked[0];
  const copy = NEXT_STEP_COPY[best.id];
  const deltaPoints = evaluation.rows.length > 0
    ? Math.max(1, Math.round(((1 - best.progress) / evaluation.rows.length) * 100))
    : 0;

  let reason = copy ? copy.reason : best.detail;
  if (best.kind === "water") {
    const missL = Math.max(0, Number((evaluation.totals.waterTargetL - evaluation.totals.waterLiters).toFixed(1)));
    reason = `Mangler ${formatDa(missL)} L til ${days} døgn`;
  } else if (best.kind === "food") {
    const missD = Math.max(0, Number((days - evaluation.totals.foodDays).toFixed(1)));
    reason = `Mangler ca. ${formatDa(missD)} døgn uden køl`;
  } else if (best.kind === "cash") {
    const missKr = Math.max(0, evaluation.totals.cashTargetDkk - evaluation.totals.cashDkk);
    reason = `Mangler ${missKr} kr. i små sedler og mønter`;
  }

  return {
    id: best.id,
    category: best.category,
    kind: best.kind,
    actionTitle: copy ? copy.title : best.title,
    reason,
    deltaPoints,
    progress: best.progress,
    row: best,
  };
}

export function getForraadAreas(inventory, manualChecks, settings, days, nowDate = new Date()) {
  const evaluation = evaluateChecklist(inventory, manualChecks, settings, days, nowDate);
  const byCat = new Map();
  for (const r of evaluation.rows) {
    if (!byCat.has(r.category)) byCat.set(r.category, []);
    byCat.get(r.category).push(r);
  }

  const areaDefs = [
    { id: "vand", name: "Væske" },
    { id: "mad", name: "Mad" },
    { id: "varme", name: "Varme" },
    { id: "stroem", name: "Lys og strøm" },
    { id: "kommunikation", name: "Radio og papir" },
    { id: "medicin", name: "Førstehjælp og medicin" },
    { id: "hygiejne", name: "Hygiejne" },
    { id: "betaling", name: "Kontanter" },
  ];
  if (settings?.hasPets) {
    areaDefs.push({ id: "dyr", name: "Dyr" });
  }

  return areaDefs.map((def) => {
    const rows = byCat.get(def.id) || [];
    const done = rows.filter((r) => r.covered).length;
    const total = rows.length;
    let statusText = "Mangler";
    let tone = "miss";

    if (def.id === "vand") {
      const ok = done === total && total > 0;
      statusText = `${formatDa(evaluation.totals.waterLiters)} af ${formatDa(evaluation.totals.waterTargetL)} L${ok ? " · klar" : ""}`;
      tone = ok ? "ok" : (evaluation.totals.waterLiters > 0 ? "mid" : "miss");
    } else if (def.id === "mad") {
      const foodRow = rows.find((r) => r.kind === "food");
      const ok = foodRow ? foodRow.covered : (done === total && total > 0);
      statusText = `${formatDa(evaluation.totals.foodDays)} af ${days} døgn${ok ? " · klar" : ""}`;
      tone = ok ? "ok" : (evaluation.totals.foodDays > 0 ? "mid" : "miss");
    } else if (def.id === "betaling") {
      const cashRow = rows.find((r) => r.kind === "cash");
      const ok = done === total && total > 0;
      if (ok) {
        statusText = evaluation.totals.cashDkk > 0 ? `${evaluation.totals.cashDkk} kr. · klar` : "Klar";
        tone = "ok";
      } else if (evaluation.totals.cashDkk > 0) {
        statusText = `${evaluation.totals.cashDkk} af ${evaluation.totals.cashTargetDkk} kr.`;
        tone = "mid";
      } else if (done > 0) {
        statusText = `${done} af ${total}`;
        tone = "mid";
      } else {
        statusText = "Mangler";
        tone = "miss";
      }
    } else {
      if (total > 0 && done === total) {
        statusText = "Klar";
        tone = "ok";
      } else if (done > 0) {
        statusText = `${done} af ${total}`;
        tone = "mid";
      } else {
        statusText = "Mangler";
        tone = "miss";
      }
    }

    return {
      id: def.id,
      name: def.name,
      rows,
      done,
      total,
      statusText,
      tone,
    };
  });
}

const MONTHS_DA = ["jan", "feb", "mar", "apr", "maj", "jun", "jul", "aug", "sep", "okt", "nov", "dec"];

export function formatShortDateDa(isoDate) {
  const d = parseDateISO(isoDate);
  if (!d) return String(isoDate || "");
  return `${d.getUTCDate()}. ${MONTHS_DA[d.getUTCMonth()]}`;
}


// ============================================================
// v7: Forråd opdelt i Mad / Drikke / Udstyr
// Ekstra felter på varer (stockSection, foodGroup) er valgfri —
// ældre varer uden felterne klassificeres ud fra kategori og navn.
// ============================================================
export const STOCK_SECTIONS = [
  { id: "mad", name: "Mad" },
  { id: "drikke", name: "Drikke" },
  { id: "udstyr", name: "Udstyr" },
];

export const FOOD_GROUPS = [
  { id: "konserves", name: "Konserves" },
  { id: "toervarer", name: "Tørvarer" },
  { id: "frugt", name: "Frugt og grønt" },
  { id: "koed", name: "Kød og fisk" },
  { id: "mejeri", name: "Mejeri" },
  { id: "snacks", name: "Snacks" },
  { id: "andet", name: "Andet" },
];

const DRINK_WORDS = /pepsi|cola|sodavand|^(?!.*\bi vand\b).*\bvand\b|juice|saft|\bøl\b|cider|energidrik|sportsdrik|iste|lemonade|limonade|danskvand|mineralvand|kildevand|fanta|sprite|faxe|squash/i;
const DRINK_TAGS = /beverage|drikke|sodas|waters|juices|drink/i;
const WATER_WORDS = /kildevand|mineralvand|drikkevand|danskvand|naturligt mineralvand/i;
const WATER_TAGS = /\bwaters\b|en:waters|mineral-water|spring-water/i;

const GROUP_RULES = [
  ["konserves", /konserves|dåse|daase|hakkede tomater|tomatpur|baked beans|tun i|makrel i|canned/i, /canned|konserves/i],
  ["koed", /kød|koed|fisk|pølse|poelse|bacon|skinke|leverpostej|makrel|tun\b|laks|sild|kylling|okse|svin/i, /meats|fishes|seafood/i],
  ["mejeri", /mælk|maelk|ost\b|smør|smoer|yoghurt|skyr|fløde|floede|mælkepulver/i, /dairies|milks|cheeses/i],
  ["frugt", /frugt|grønt|groent|bær|baer|rosin|tomat|majs|ært|aert|bønne|boenne|grøntsag/i, /fruits|vegetables/i],
  ["snacks", /snack|chips|kiks|chokolade|slik|nød|noed|müslibar|muslibar|proteinbar|bolsje/i, /snacks|chocolates|biscuits/i],
  ["toervarer", /pasta|ris\b|mel\b|gryn|havre|knækbrød|knaekbroed|rugbrød|mysli|müsli|linser|bønner tør|sukker|salt|kaffe|te\b|pulver|nudler|couscous|bulgur/i, /pastas|rices|cereals|flours/i],
];

export function isWaterProduct(name, tags) {
  return WATER_WORDS.test(String(name || "")) || WATER_TAGS.test(String(tags || ""));
}

export function classifyStockItem(item) {
  const it = item || {};
  const name = String(it.name || "");
  const tags = Array.isArray(it.offTags) ? it.offTags.join(" ") : String(it.offTags || "");
  let section = it.stockSection;
  if (!STOCK_SECTIONS.some((s) => s.id === section)) {
    if (it.checklistId === "mad_tilberedning") section = "udstyr";
    else if (it.category === "vand") section = "drikke";
    else if (it.category === "mad" || !it.category) {
      section = DRINK_WORDS.test(name) || DRINK_TAGS.test(tags) ? "drikke" : "mad";
    } else section = "udstyr";
  }
  let group = "";
  if (section === "mad") {
    group = FOOD_GROUPS.some((g) => g.id === it.foodGroup) ? it.foodGroup : "";
    if (!group) {
      const hit = GROUP_RULES.find(([, nameRe, tagRe]) => nameRe.test(name) || tagRe.test(tags));
      group = hit ? hit[0] : "andet";
    }
  }
  return { section, group };
}

export function suggestStockPlacement(found) {
  // Gemte opslag bevarer den placering, brugeren eller det forrige opslag valgte.
  if (found && STOCK_SECTIONS.some((s) => s.id === found.stockSection)) {
    return {
      category: found.category || (found.stockSection === "udstyr" ? "stroem" : "mad"),
      checklistId: found.checklistId || "",
      stockSection: found.stockSection,
      foodGroup: found.stockSection === "mad" ? (found.foodGroup || "") : "",
    };
  }
  const name = String(found?.name || "");
  const tags = Array.isArray(found?.categoriesTags) ? found.categoriesTags.join(" ") : String(found?.categoriesTags || "");
  if (isWaterProduct(name, tags) || isPlainWater(name)) return { category: "vand", checklistId: "vand_drikkevand", stockSection: "drikke", foodGroup: "" };
  if (DRINK_TAGS.test(tags) || DRINK_WORDS.test(name)) return { category: "mad", checklistId: "", stockSection: "drikke", foodGroup: "" };
  const probe = classifyStockItem({ name, category: "mad", offTags: tags });
  return { category: "mad", checklistId: "mad_lager", stockSection: "mad", foodGroup: probe.group };
}

function expirySortKey(item) {
  return item && item.expiryDate && parseDateISO(item.expiryDate) ? item.expiryDate : "9999-12-31";
}

export function sortByExpiry(items) {
  return [...(items || [])].sort((a, b) => expirySortKey(a).localeCompare(expirySortKey(b)) || String(a.name || "").localeCompare(String(b.name || ""), "da"));
}

export function getStockView(inventory, section, group = "alle") {
  const live = (inventory || []).filter((it) => (Number(it.count) || 0) > 0);
  const inSection = live.filter((it) => classifyStockItem(it).section === section);
  const counts = {};
  if (section === "mad") {
    counts.alle = inSection.length;
    for (const g of FOOD_GROUPS) counts[g.id] = 0;
    for (const it of inSection) counts[classifyStockItem(it).group] += 1;
  }
  const items = section === "mad" && group !== "alle"
    ? inSection.filter((it) => classifyStockItem(it).group === group)
    : inSection;
  return { items: sortByExpiry(items), counts, sectionCount: inSection.length };
}

export function getSoonExpiring(inventory, nowDate = new Date(), windowDays = 30) {
  const watch = getExpiryWatch(inventory, nowDate, windowDays);
  return [...watch.expired, ...watch.expiringSoon];
}

export function buildPlanCards(plan) {
  const cards = [];
  const phases = [
    ["Gør nu", plan?.now || [], true],
    ["Den første time", plan?.firstHour || [], false],
    ["De første 3 døgn", plan?.threeDays || [], false],
  ];
  for (const [label, steps, urgent] of phases) {
    steps.forEach((step, i) => {
      const s = typeof step === "string" ? { title: "", detail: step } : (step || {});
      cards.push({ kind: "step", phase: label, urgent, title: s.title || "", detail: s.detail || "", emphasis: s.emphasis || [], index: i + 1, total: steps.length });
    });
  }
  cards.push({ kind: "udstyr", phase: "Udstyr", urgent: false });
  return cards;
}


// ============================================================
// v8: samlet lageroversigt med søgning, gruppering og sortering
// ============================================================
export const STOCK_GROUPS = [
  { id: "drikke", name: "Drikke" },
  ...FOOD_GROUPS.filter((g) => g.id !== "andet").map((g) => ({ id: "mad_" + g.id, name: g.name })),
  { id: "medicin", name: "Medicin og førstehjælp" },
  { id: "stroem", name: "Lys og strøm" },
  { id: "hygiejne", name: "Hygiejne" },
  { id: "varme", name: "Varme" },
  { id: "kommunikation", name: "Radio og kommunikation" },
  { id: "betaling", name: "Kontanter og betaling" },
  { id: "udstyr_mad", name: "Madlavning" },
  { id: "dyr", name: "Dyr" },
  { id: "andet", name: "Andet" },
];

export function getStockGroup(item) {
  const place = classifyStockItem(item);
  let id = "andet";
  if (place.section === "drikke") id = "drikke";
  else if (place.section === "mad") id = place.group === "andet" ? "andet" : "mad_" + place.group;
  else if (item?.checklistId === "mad_tilberedning") id = "udstyr_mad";
  else if (["medicin", "stroem", "hygiejne", "varme", "kommunikation", "betaling", "dyr"].includes(item?.category)) id = item.category;
  return STOCK_GROUPS.find((g) => g.id === id) || STOCK_GROUPS[STOCK_GROUPS.length - 1];
}

function searchText(value) {
  return String(value ?? "").toLocaleLowerCase("da-DK").normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
}

export function getStockOverview(inventory, options = {}) {
  const { section = "alt", foodGroup = "alle", query = "", sort = "kategori" } = options;
  const terms = searchText(query).trim().split(/\s+/).filter(Boolean);
  const sectionNames = { mad: "Mad", drikke: "Drikke", udstyr: "Udstyr" };
  const live = (inventory || []).filter((it) => (Number(it.count) || 0) > 0);
  const items = live.filter((it) => {
    const place = classifyStockItem(it);
    if (section !== "alt" && place.section !== section) return false;
    if (section === "mad" && foodGroup !== "alle" && place.group !== foodGroup) return false;
    if (!terms.length) return true;
    const hay = searchText([it.name, it.location, it.barcode, getStockGroup(it).name, sectionNames[place.section]].join(" "));
    return terms.every((t) => hay.includes(t));
  });
  const byName = (a, b) => String(a.name || "").localeCompare(String(b.name || ""), "da", { sensitivity: "base" });
  const sorted = sort === "navn" ? [...items].sort(byName) : sortByExpiry(items);
  const groups = sort === "kategori"
    ? STOCK_GROUPS.map((g) => ({ ...g, items: sorted.filter((it) => getStockGroup(it).id === g.id) })).filter((g) => g.items.length > 0)
    : (sorted.length ? [{ id: sort, name: sort === "navn" ? "Navn" : "Udløbsdato", items: sorted }] : []);
  return { items: sorted, groups, total: live.length };
}

// ============================================================
// v10: mad og drikke i én liste samt automatisk beregning af kcal
// ============================================================
export const PRODUCT_FILTERS = [
  { id: "konserves", name: "Konserves" },
  { id: "toervarer", name: "Tørvarer" },
  { id: "friskt", name: "Friskt" },
  { id: "snacks", name: "Snacks" },
  { id: "drikke", name: "Drikke" },
  { id: "andet", name: "Andet" },
];

function numeric(value) {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "string") value = value.trim().replace(",", ".");
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function normalizedGrams(value, unit) {
  const n = numeric(value);
  if (n === null || n <= 0) return null;
  switch (String(unit || "g").toLowerCase()) {
    case "g": case "gr": case "ml": return n;
    case "kg": case "l": return n * 1000;
    case "cl": return n * 10;
    case "dl": return n * 100;
    default: return null;
  }
}

export function parseProductQuantity(p) {
  if (!p) return null;
  const rawUnit = String(p.product_quantity_unit || "g").toLowerCase();
  const direct = normalizedGrams(p.product_quantity, rawUnit);
  if (direct !== null) return { base: direct, liquid: ["ml", "cl", "dl", "l"].includes(rawUnit) };

  const q = String(p.quantity || "").toLowerCase().replace(/,/g, ".");
  const multi = q.match(/(\d+)\s*[x×*]\s*(\d+(?:\.\d+)?)\s*(kg|gr|g|ml|cl|dl|l)(?![a-z])/i);
  if (multi) {
    const base = normalizedGrams(multi[2], multi[3]);
    if (base !== null) return { base: base * Number(multi[1]), liquid: ["ml", "cl", "dl", "l"].includes(multi[3]) };
  }
  const rev = q.match(/(\d+(?:\.\d+)?)\s*(kg|gr|g|ml|cl|dl|l)\s*[x×*]\s*(\d+)/i);
  if (rev) {
    const base = normalizedGrams(rev[1], rev[2]);
    if (base !== null) return { base: base * Number(rev[3]), liquid: ["ml", "cl", "dl", "l"].includes(rev[2]) };
  }
  const single = q.match(/(\d+(?:\.\d+)?)\s*(kg|gr|g|ml|cl|dl|l)(?![a-z])/i);
  if (single) {
    const base = normalizedGrams(single[1], single[2]);
    if (base !== null) return { base, liquid: ["ml", "cl", "dl", "l"].includes(single[2]) };
  }
  return null;
}

export function kcalFromOFF(p) {
  if (!p) return null;
  const n = p.nutriments || {};
  const serving = numeric(n["energy-kcal_serving"]);
  let per100 = numeric(n["energy-kcal_100g"]);
  // Nogle produkter registrerer kcal pr. 100 som 0-standard; brug servering hvis den har værdi.
  if (per100 === 0 && serving !== null && serving > 0) per100 = null;
  const pack = parseProductQuantity(p);

  if (per100 !== null && pack) return Math.round(per100 * pack.base / 100);
  if (serving !== null) {
    const servingQty = numeric(p.serving_quantity);
    if (pack && servingQty && servingQty > 0) return Math.round(serving * pack.base / servingQty);
    const servings = numeric(p.servings_per_pack || n["servings_per_pack"]);
    if (servings && servings > 0) return Math.round(serving * servings);
    return Math.round(serving);
  }
  return null;
}

const ZERO_DRINK = /pepsi\s*max|coca[-\s]?cola\s*(zero|light)|\bcoke\s*zero\b|\bzero\b|\blight\s*(cola|sodavand)|sukkerfri|sugar[-\s]?free|diet\s*(cola|coke|pepsi)/i;

export function knownBarcodeProduct(barcode) {
  const k = KNOWN_BARCODES[String(barcode || "")];
  if (!k) return null;
  return { barcode: String(barcode), ...k, photo: null, imageUrl: "", source: "Lokal vareliste" };
}

export function isDrinkingWater(item) {
  const it = item || {};
  if (classifyStockItem(it).section !== "drikke") return false;
  const name = String(it.name || "");
  if (/pepsi|cola|sodavand|juice|saft|fanta|sprite|tonica|tonic/i.test(name)) return false;
  if (it.category === "vand" || it.checklistId === "vand_drikkevand") return true;
  const tags = Array.isArray(it.offTags) ? it.offTags.join(" ") : String(it.offTags || "");
  return isWaterProduct(name, tags) || /^\s*(vand|water|postevand|hanevand)(\s|$)/i.test(name);
}

export function productFilterId(item) {
  const p = classifyStockItem(item);
  if (p.section === "udstyr") return "";
  if (p.section === "drikke") return "drikke";
  if (["frugt", "koed", "mejeri"].includes(p.group)) return "friskt";
  return PRODUCT_FILTERS.some((f) => f.id === p.group) ? p.group : "andet";
}

export function getFoodStock(inventory, filter = "alle", query = "") {
  const live = (inventory || []).filter((it) => (Number(it.count) || 0) > 0 && classifyStockItem(it).section !== "udstyr");
  const filters = [{ id: "alle", name: "Alle" }, ...PRODUCT_FILTERS.filter((f) => live.some((it) => productFilterId(it) === f.id))];
  const active = filters.some((f) => f.id === filter) ? filter : "alle";
  const terms = searchText(query).trim().split(/\s+/).filter(Boolean);
  const items = live.filter((it) => {
    const f = productFilterId(it);
    if (active !== "alle" && f !== active) return false;
    if (!terms.length) return true;
    const fname = PRODUCT_FILTERS.find((x) => x.id === f)?.name || "";
    const hay = searchText([it.name, it.location, it.barcode, fname, getStockGroup(it).name].join(" "));
    return terms.every((t) => hay.includes(t));
  });
  return { items: sortByExpiry(items), filters: live.length ? filters : [], active, total: live.length };
}

export function estimateItemKcal(item) {
  const place = classifyStockItem(item);
  if (place.section === "udstyr") return null;
  if (place.section === "drikke") {
    if (isDrinkingWater(item) || ZERO_DRINK.test(String(item.name || ""))) return 0;
    if (item.barcode && KNOWN_BARCODES[item.barcode]) return KNOWN_BARCODES[item.barcode].kcalPerUnit;
    const liters = volumeLiters(item);
    if (liters !== null && liters > 0) return Math.round(KCAL_ESTIMATES.drikke * liters / 0.33);
    return KCAL_ESTIMATES.drikke;
  }
  if (item.unit === "kcal" && numeric(item.amount) !== null) return numeric(item.amount);
  if (item.unit === "doegn" && numeric(item.amount) !== null) return numeric(item.amount) * ESTIMATES.kcalPerPersonPerDay;
  return KCAL_ESTIMATES[place.group] ?? KCAL_ESTIMATES.andet;
}

function volumeLiters(item) {
  const amount = numeric(item?.amount) || 0;
  if (amount <= 0) return null;
  if (item.unit === "L") return amount;
  if (item.unit === "ml") return amount / 1000;
  if (item.unit === "cl") return amount / 100;
  if (item.unit === "dl") return amount / 10;
  return null;
}

export function fluidLitersForItem(item) {
  if (classifyStockItem(item).section !== "drikke") return 0;
  const v = volumeLiters(item);
  if (v !== null) return v;
  if (numeric(item.packageMl) > 0) return numeric(item.packageMl) / 1000;
  const parsed = parseProductQuantity({ quantity: String(item.name || "") });
  if (parsed && parsed.liquid) return parsed.base / 1000;
  return isDrinkingWater(item) ? KCAL_ESTIMATES.vandLiter : 0;
}

export function waterLitersForItem(item) {
  if (!isDrinkingWater(item)) return 0;
  const v = volumeLiters(item);
  if (v !== null) return v;
  if (numeric(item.packageMl) > 0) return numeric(item.packageMl) / 1000;
  const parsed = parseProductQuantity({ quantity: String(item.name || "") });
  if (parsed && parsed.liquid) return parsed.base / 1000;
  return KCAL_ESTIMATES.vandLiter;
}

export function hasKcal(item) {
  return item && item.kcalPerUnit !== null && item.kcalPerUnit !== undefined && item.kcalPerUnit !== "" && numeric(item.kcalPerUnit) !== null;
}

export function itemKcal(item) {
  const place = classifyStockItem(item);
  if (place.section === "udstyr" || isDrinkingWater(item)) return 0;
  if (hasKcal(item)) return numeric(item.kcalPerUnit);
  return estimateItemKcal(item) || 0;
}

export function migrateItemNutrition(item, cached = null) {
  if (!item || classifyStockItem(item).section === "udstyr") return item;
  let next = item;
  const known = knownBarcodeProduct(item.barcode);
  if (known && (!item.name || item.name === "Vare " + item.barcode)) {
    next = { ...next, name: known.name, category: known.category, checklistId: known.checklistId, stockSection: known.stockSection, foodGroup: "" };
  }
  if (hasKcal(next)) return next;

  if (cached && hasKcal(cached) && cached.kcalSource === "OFF") {
    return { ...next, kcalPerUnit: numeric(cached.kcalPerUnit), kcalSource: "OFF" };
  }
  const explicit = classifyStockItem(next).section === "mad" && (next.unit === "kcal" || next.unit === "doegn") && numeric(next.amount) > 0;
  let source = "skøn";
  if (explicit) source = next.barcode && next.unit === "kcal" && Array.isArray(next.offTags) && next.offTags.length ? "OFF" : "manuel";
  return { ...next, kcalPerUnit: estimateItemKcal(next), kcalSource: source };
}

export function nutritionSummary(item) {
  const count = Math.max(0, Number(item?.count) || 0);
  if (isDrinkingWater(item)) {
    const days = waterLitersForItem(item) * count / ESTIMATES_WATER;
    return "≈ " + formatDa(Number(days.toFixed(1))) + " døgn væske for 1 person";
  }
  const kcal = itemKcal(item) * count;
  if (classifyStockItem(item).section === "drikke" && kcal === 0) return "Tæller kun som drikke";
  return "≈ " + formatDa(Number((kcal / ESTIMATES.kcalPerPersonPerDay).toFixed(1))) + " døgn for 1 person";
}

const ESTIMATES_WATER = 3;

export function expiryMark(item, now = new Date()) {
  const d = daysUntilExpiry(item?.expiryDate, now);
  if (d === null) return { text: "", warning: false, expired: false, cls: "" };
  const date = formatShortDateDa(item.expiryDate);
  if (d < 0) return { text: date, warning: true, expired: true, cls: "expired" };
  if (d <= 30) return { text: date, warning: true, expired: false, cls: "soon" };
  return { text: date, warning: false, expired: false, cls: "" };
}

export function getRenewalList(inventory, now = new Date()) {
  const all = getSoonExpiring(inventory, now, 30).map((item) => ({
    ...item,
    renewalText: (item.daysLeft < 0 ? "udløb " : "udløber ") + formatShortDateDa(item.expiryDate),
  }));
  return { items: all.slice(0, 3), total: all.length, hasMore: all.length > 3 };
}

function isPlainWater(name) { return /^ *(vand|water|postevand|hanevand)( |$)/i.test(String(name ?? '')); }


// Planindhold vises altid som escapet tekst. Kun valgte fremhævninger bliver til <strong>.
function escapePlanHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll(String.fromCharCode(34), "&quot;")
    .replaceAll(String.fromCharCode(39), "&#39;");
}

export function renderPlanDetail(step, radio = "") {
  const fill = (value) => String(value ?? "").split("{RADIO}").join(String(radio ?? ""));
  const raw = step?.emphasis;
  const terms = (Array.isArray(raw) ? raw : raw ? [raw] : []).filter(Boolean).slice(0, 2).map(fill);
  const used = new Set();
  const inline = (value) => {
    const s = fill(value);
    let html = "", plain = "";
    for (let i = 0; i < s.length;) {
      const k = terms.findIndex((t, n) => t && !used.has(n) && s.startsWith(t, i));
      if (k >= 0) {
        html += escapePlanHtml(plain) + "<strong>" + escapePlanHtml(terms[k]) + "</strong>";
        plain = "";
        used.add(k);
        i += terms[k].length;
      } else {
        plain += s[i++];
      }
    }
    return html + escapePlanHtml(plain);
  };
  const d = step?.detail;
  const structured = d && typeof d === "object";
  const text = structured ? d.text : d;
  const items = structured && Array.isArray(d.items) ? d.items : [];
  const paragraph = text ? '<p class="step-detail">' + inline(text) + "</p>" : "";
  const list = items.length ? '<ul class="step-list">' + items.map((it) => "<li>" + inline(it) + "</li>").join("") + "</ul>" : "";
  return paragraph + list;
}

// ============================================================
// v12: grupperet forråd og makronæringsstoffer pr. stk.
// ============================================================
export const MACROS = [
  { key: "proteinPerUnit", off: "proteins", label: "Protein" },
  { key: "fatPerUnit", off: "fat", label: "Fedt" },
  { key: "carbsPerUnit", off: "carbohydrates", label: "Kulhydrat" },
];

export function nutrientNumber(value) {
  if (typeof value === "boolean") return null;
  return numeric(value);
}

export function macrosFromOFF(p) {
  const n = p?.nutriments || {};
  const pack = parseProductQuantity(p);
  const servingQty = numeric(p?.serving_quantity);
  const out = {};
  for (const m of MACROS) {
    const per100 = nutrientNumber(n[m.off + "_100g"]);
    const serving = nutrientNumber(n[m.off + "_serving"]);
    let value = null;
    if (pack && per100 !== null) value = per100 * pack.base / 100;
    else if (pack && serving !== null && servingQty > 0) value = serving * pack.base / servingQty;
    out[m.key] = value === null ? null : Number(value.toFixed(1));
  }
  return out;
}

export function storedMacros(item) {
  const out = {};
  for (const m of MACROS) out[m.key] = nutrientNumber(item?.[m.key]);
  return out;
}

export function getGroupedFoodStock(inventory) {
  const all = getFoodStock(inventory, "alle", "");
  const order = ["drikke", "konserves", "toervarer", "friskt", "snacks", "andet"];
  return {
    total: all.total,
    groups: order.map((id) => ({
      id,
      name: PRODUCT_FILTERS.find((f) => f.id === id).name,
      items: sortByExpiry(all.items.filter((it) => productFilterId(it) === id)),
    })).filter((g) => g.items.length > 0),
  };
}

export function computeNutritionTotals(inventory, settings, days, nowDate = new Date()) {
  const totals = computeStockTotals(inventory, settings, days, nowDate);
  const persons = Math.max(1, Number(settings?.persons) || 1);
  const sum = { proteinPerUnit: 0, fatPerUnit: 0, carbsPerUnit: 0 };
  const known = { proteinPerUnit: 0, fatPerUnit: 0, carbsPerUnit: 0 };
  const missing = { proteinPerUnit: 0, fatPerUnit: 0, carbsPerUnit: 0 };
  let estimated = false;
  for (const it of inventory || []) {
    const count = Math.max(0, Number(it.count) || 0);
    if (count <= 0 || classifyStockItem(it).section === "udstyr" || isDrinkingWater(it)) continue;
    const exp = daysUntilExpiry(it.expiryDate, nowDate);
    if (exp !== null && exp < 0) continue;
    if (it.kcalSource === "skøn" || !hasKcal(it)) {
      if (itemKcal(it) > 0) estimated = true;
    }
    for (const m of MACROS) {
      const v = nutrientNumber(it[m.key]);
      if (v === null) {
        // Sukkerfri sodavand uden kalorier bidrager ikke med næring.
        if (!(classifyStockItem(it).section === "drikke" && hasKcal(it) && itemKcal(it) === 0)) missing[m.key]++;
      } else {
        sum[m.key] += v * count;
        known[m.key]++;
      }
    }
  }
  const result = {
    kcal: totals.foodKcal + Math.round(Math.max(0, totals.foodDays - totals.foodKcal / (persons * ESTIMATES.kcalPerPersonPerDay)) * persons * ESTIMATES.kcalPerPersonPerDay),
    foodDays: totals.foodDays,
    persons,
    estimated,
    partial: MACROS.some((m) => missing[m.key] > 0),
  };
  for (const m of MACROS) {
    result[m.key] = known[m.key] > 0 ? Number(sum[m.key].toFixed(1))
      : (missing[m.key] === 0 && totals.foodDays === 0 ? 0 : null);
  }
  return result;
}
