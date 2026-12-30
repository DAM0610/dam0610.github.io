// Lokal IndexedDB-lagring — alle personlige data bliver 100 % på enheden.
import { validateBackupPayload, migrateItemNutrition } from "./logic.js";
import { APP_VERSION } from "./data.js";

const DB_NAME = "beredskab_db_v1";
const DB_VERSION = 1;

const DEFAULT_SETTINGS = {
  id: "main",
  persons: 1,
  hasPets: false,
  targetDays: 3,
  region: "nordjylland",
  meetingPlace: "",
  lastMonthlyCheck: null,
};

let dbPromise = null;

export function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("settings")) db.createObjectStore("settings", { keyPath: "id" });
      if (!db.objectStoreNames.contains("inventory")) db.createObjectStore("inventory", { keyPath: "id" });
      if (!db.objectStoreNames.contains("barcodeCatalogue")) db.createObjectStore("barcodeCatalogue", { keyPath: "barcode" });
      if (!db.objectStoreNames.contains("contacts")) db.createObjectStore("contacts", { keyPath: "id" });
      if (!db.objectStoreNames.contains("kv")) db.createObjectStore("kv", { keyPath: "key" });
      if (!db.objectStoreNames.contains("shoppingExtra")) db.createObjectStore("shoppingExtra", { keyPath: "id" });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function tx(storeName, mode, fn) {
  return openDb().then((db) => new Promise((resolve, reject) => {
    const t = db.transaction(storeName, mode);
    const store = t.objectStore(storeName);
    const req = fn(store);
    let result;
    if (req) req.onsuccess = () => { result = req.result; };
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error || (req && req.error));
  }));
}

export async function getAllState() {
  const state = await readAllState();
  const cached = new Map(state.barcodeCatalogue.map((c) => [c.barcode, c]));
  const changed = state.inventory
    .map((it) => migrateItemNutrition(it, it.barcode ? cached.get(it.barcode) : null))
    .filter((it, i) => it !== state.inventory[i]);
  if (!changed.length) return state;
  const db = await openDb();
  await new Promise((resolve, reject) => {
    const t = db.transaction("inventory", "readwrite");
    const store = t.objectStore("inventory");
    for (const it of changed) store.put(it);
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
  // Returnér aktuelle data, hvis en anden fane har skrevet imens.
  return readAllState();
}

async function readAllState() {
  const [settingsRec, inventory, barcodeCatalogue, contacts, shoppingExtra, manualRec, shopChkRec, shelterRec, planRec] = await Promise.all([
    tx("settings", "readonly", (s) => s.get("main")),
    tx("inventory", "readonly", (s) => s.getAll()),
    tx("barcodeCatalogue", "readonly", (s) => s.getAll()),
    tx("contacts", "readonly", (s) => s.getAll()),
    tx("shoppingExtra", "readonly", (s) => s.getAll()),
    tx("kv", "readonly", (s) => s.get("manualChecks")),
    tx("kv", "readonly", (s) => s.get("shoppingChecked")),
    tx("kv", "readonly", (s) => s.get("shelterPlaces")),
    tx("kv", "readonly", (s) => s.get("planChecks")),
  ]);
  return {
    settings: { ...DEFAULT_SETTINGS, ...(settingsRec || {}) },
    inventory: inventory || [],
    barcodeCatalogue: barcodeCatalogue || [],
    contacts: contacts || [],
    shoppingExtra: shoppingExtra || [],
    manualChecks: (manualRec && manualRec.value) || {},
    shoppingChecked: (shopChkRec && shopChkRec.value) || {},
    shelterPlaces: (shelterRec && shelterRec.value) || [],
    planChecks: (planRec && planRec.value) || {},
  };
}

export const saveSettings = (settings) => tx("settings", "readwrite", (s) => s.put({ ...DEFAULT_SETTINGS, ...settings, id: "main" }));
export const putInventoryItem = (item) => tx("inventory", "readwrite", (s) => s.put(item));
export const deleteInventoryItem = (id) => tx("inventory", "readwrite", (s) => s.delete(id));

export const getBarcodeEntry = (barcode) => tx("barcodeCatalogue", "readonly", (s) => s.get(barcode));
export const putBarcodeEntry = (entry) => tx("barcodeCatalogue", "readwrite", (s) => s.put(entry));

export const putContact = (contact) => tx("contacts", "readwrite", (s) => s.put(contact));
export const deleteContact = (id) => tx("contacts", "readwrite", (s) => s.delete(id));

export const saveManualChecks = (obj) => tx("kv", "readwrite", (s) => s.put({ key: "manualChecks", value: obj }));
export const saveShoppingChecked = (obj) => tx("kv", "readwrite", (s) => s.put({ key: "shoppingChecked", value: obj }));

// Ekstra lokale lister (samme kv-store, ingen skemaændring): egne beskyttelsesrum og afkrydsede plantrin.
export const getKv = async (key) => {
  const rec = await tx("kv", "readonly", (s) => s.get(key));
  return rec ? rec.value : undefined;
};
export const setKv = (key, value) => tx("kv", "readwrite", (s) => s.put({ key, value }));

export const putShoppingExtra = (item) => tx("shoppingExtra", "readwrite", (s) => s.put(item));
export const deleteShoppingExtra = (id) => tx("shoppingExtra", "readwrite", (s) => s.delete(id));

export async function exportBackup() {
  const state = await getAllState();
  return {
    app: "beredskab",
    version: APP_VERSION,
    exportedAt: new Date().toISOString(),
    settings: {
      persons: state.settings.persons,
      hasPets: state.settings.hasPets,
      targetDays: state.settings.targetDays,
      region: state.settings.region,
      meetingPlace: state.settings.meetingPlace,
      lastMonthlyCheck: state.settings.lastMonthlyCheck,
    },
    inventory: state.inventory,
    barcodeCatalogue: state.barcodeCatalogue,
    contacts: state.contacts,
    manualChecks: state.manualChecks,
    shoppingExtra: state.shoppingExtra,
    shoppingChecked: state.shoppingChecked,
  };
}

export async function importBackup(rawPayload) {
  const clean = validateBackupPayload(rawPayload);
  const db = await openDb();
  // Bevar ekstra lokale lister, som ældre backup-filer ikke indeholder.
  const [prevShelters, prevPlanChecks] = await Promise.all([getKv("shelterPlaces"), getKv("planChecks")]);
  await new Promise((resolve, reject) => {
    const stores = ["settings", "inventory", "barcodeCatalogue", "contacts", "kv", "shoppingExtra"];
    const t = db.transaction(stores, "readwrite");
    for (const name of stores) t.objectStore(name).clear();
    t.objectStore("settings").put({ ...clean.settings, id: "main" });
    for (const it of clean.inventory) t.objectStore("inventory").put(it);
    for (const bc of clean.barcodeCatalogue) t.objectStore("barcodeCatalogue").put(bc);
    for (const ct of clean.contacts) t.objectStore("contacts").put(ct);
    for (const se of clean.shoppingExtra) t.objectStore("shoppingExtra").put(se);
    t.objectStore("kv").put({ key: "manualChecks", value: clean.manualChecks });
    t.objectStore("kv").put({ key: "shoppingChecked", value: clean.shoppingChecked });
    if (prevShelters) t.objectStore("kv").put({ key: "shelterPlaces", value: prevShelters });
    if (prevPlanChecks) t.objectStore("kv").put({ key: "planChecks", value: prevPlanChecks });
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
  });
  return clean;
}
