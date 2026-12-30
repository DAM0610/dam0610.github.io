import { kcalFromOFF, macrosFromOFF, parseProductQuantity } from "./logic.js";
// Stregkodescanner (native BarcodeDetector med fallback til lokal vendor/html5-qrcode.min.js)
// + Open Food Facts opslag + billedskalering til lokal lagring.

export async function downscaleImageFile(file, maxDim = 800, quality = 0.78) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL("image/jpeg", quality));
      };
      img.onerror = () => reject(new Error("Kunne ikke læse billedet."));
      img.src = reader.result;
    };
    reader.onerror = () => reject(new Error("Kunne ikke indlæse filen."));
    reader.readAsDataURL(file);
  });
}

export async function fetchImageAsDataUrl(url, maxDim = 600) {
  if (!url) return "";
  try {
    const res = await fetch(url, { mode: "cors" });
    if (!res.ok) return "";
    const blob = await res.blob();
    return await downscaleImageFile(blob, maxDim, 0.75);
  } catch {
    return "";
  }
}

export const LOOKUP_TIMEOUT_MS = 2500;

export async function lookupOpenFoodFacts(barcode, timeoutMs = LOOKUP_TIMEOUT_MS) {
  const clean = String(barcode || "").replace(/[^0-9A-Za-z]/g, "");
  if (!clean) return null;
  if (!navigator.onLine) return null;

  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    const res = await fetch(
      `https://world.openfoodfacts.org/api/v2/product/${encodeURIComponent(clean)}.json?fields=product_name,product_name_da,brands,quantity,product_quantity,product_quantity_unit,serving_quantity,serving_size,nutriments,image_front_small_url,categories_tags`,
      { signal: ctrl.signal }
    );
    clearTimeout(timer);
    // 404 = produktet findes ikke hos Open Food Facts. Læs body så forbindelsen lukkes pænt.
    if (!res.ok) {
      await res.text().catch(() => "");
      return null;
    }
    const data = await res.json();
    if (!data || data.status !== 1 || !data.product) return null;

    const p = data.product;
    const rawName = p.product_name_da || p.product_name || "";
    const brand = p.brands ? String(p.brands).split(",")[0].trim() : "";
    const name = rawName && brand && !rawName.toLowerCase().includes(brand.toLowerCase())
      ? `${brand} — ${rawName}`
      : (rawName || brand || "");

    const categoriesTags = Array.isArray(p.categories_tags) ? p.categories_tags : [];
    const cats = categoriesTags.join(" ");
    const isWater = /\bwaters?\b|mineral-water|spring-water/i.test(cats) || /kildevand|mineralvand|drikkevand/i.test(name);

    let amount = Number(p.product_quantity) || 0;
    let unit = isWater ? "L" : "g";
    const rawUnit = String(p.product_quantity_unit || "").toLowerCase();

    if (isWater) {
      if (rawUnit === "ml") { amount = Number((amount / 1000).toFixed(2)); unit = "L"; }
      else if (rawUnit === "cl") { amount = Number((amount / 100).toFixed(2)); unit = "L"; }
      else if (rawUnit === "l") { unit = "L"; }
      else if (amount >= 100) { amount = Number((amount / 1000).toFixed(2)); unit = "L"; }
    } else if (/beverage|sodas|juices|drinks/i.test(cats)) {
      unit = "stk";
      amount = 1;
    } else {
      const kcal100 = Number(p.nutriments?.["energy-kcal_100g"] || p.nutriments?.["energy-kcal"]);
      if (kcal100 > 0 && amount > 0 && (rawUnit === "g" || rawUnit === "ml" || !rawUnit)) {
        amount = Math.round((kcal100 * amount) / 100);
        unit = "kcal";
      } else if (rawUnit === "kg") {
        unit = "kg";
      } else if (rawUnit === "g") {
        unit = "g";
      } else {
        unit = "stk";
        amount = 1;
      }
    }

    const pack = parseProductQuantity(p);
    const kcalPerUnit = kcalFromOFF(p);
    if (pack) {
      if (isWater || pack.liquid) { amount = Number((pack.base / 1000).toFixed(3)); unit = "L"; }
      else if (pack.base >= 1000 && pack.base % 1000 === 0) { amount = pack.base / 1000; unit = "kg"; }
      else { amount = pack.base; unit = "g"; }
    }

    // Billedet hentes ikke her: formularen skal vises uden at vente på netværk.
    return {
      barcode: clean,
      name,
      category: isWater ? "vand" : "mad",
      checklistId: isWater ? "vand_drikkevand" : "mad_lager",
      amount: amount || 1,
      unit,
      photo: null,
      kcalPerUnit,
      kcalSource: kcalPerUnit !== null ? 'OFF' : null,
      ...macrosFromOFF(p),
      macrosVersion: 1,
      packageMl: pack && pack.liquid ? pack.base : null,
      imageUrl: p.image_front_small_url || "",
      categoriesTags,
      source: "Open Food Facts",
    };
  } catch {
    return null;
  }
}

// html5-qrcode kalder video.play() uden catch. Når kameraet lukkes, før afspilningen
// er startet, giver det en ubehandlet "play() request was interrupted"-fejl.
// Fang kun den fejl; andre afspilningsfejl sendes videre.
let playGuardInstalled = false;
function installPlayGuard() {
  if (playGuardInstalled || typeof HTMLMediaElement === "undefined") return;
  playGuardInstalled = true;
  const originalPlay = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function (...args) {
    const p = originalPlay.apply(this, args);
    if (p && typeof p.catch === "function") {
      return p.catch((err) => {
        if (err && err.name === "AbortError") return undefined;
        throw err;
      });
    }
    return p;
  };
}

let preferredBackCameraId = null;

// Vælg telefonens hovedkamera bag (ikke tele/zoom-linse). På Android hedder det typisk "camera2 0, facing back".
async function pickBackCamera() {
  if (preferredBackCameraId || !navigator.mediaDevices?.enumerateDevices) return preferredBackCameraId;
  try {
    const devices = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "videoinput");
    const labelled = devices.filter((d) => d.label);
    if (!labelled.length) return null;
    const back = labelled.filter((d) => /back|rear|bag|environment|facing back/i.test(d.label));
    const pool = back.length ? back : labelled;
    const main = pool.find((d) => /camera2 0\b|camera 0\b/i.test(d.label))
      || pool.find((d) => !/tele|zoom|ultra|wide|macro/i.test(d.label))
      || pool[0];
    preferredBackCameraId = main?.deviceId || null;
  } catch {
    preferredBackCameraId = null;
  }
  return preferredBackCameraId;
}

function cameraConstraints(deviceId) {
  const base = { width: { ideal: 1280 }, height: { ideal: 720 } };
  return deviceId ? { ...base, deviceId: { exact: deviceId } } : { ...base, facingMode: { ideal: "environment" } };
}

async function openCamera() {
  const id = await pickBackCamera();
  try {
    return await navigator.mediaDevices.getUserMedia({ video: cameraConstraints(id), audio: false });
  } catch {
    preferredBackCameraId = null;
    return navigator.mediaDevices.getUserMedia({ video: cameraConstraints(null), audio: false });
  }
}

async function resetCameraZoom(stream) {
  const track = stream?.getVideoTracks?.()[0];
  if (!track || typeof track.getCapabilities !== "function") return;
  try {
    const caps = track.getCapabilities();
    if (caps?.zoom && Number.isFinite(caps.zoom.min)) {
      await track.applyConstraints({ advanced: [{ zoom: caps.zoom.min }] });
    }
  } catch {
    // Scanning fortsætter, hvis kameraet ikke tillader ændring af zoom.
  }
}

function addScannerFrame(container) {
  const frame = document.createElement("div");
  frame.className = "scanner-frame";
  frame.setAttribute("aria-hidden", "true");
  container.appendChild(frame);
}

export class CameraBarcodeScanner {
  constructor(containerEl, onDetected, onStatus) {
    this.containerEl = containerEl;
    this.onDetected = onDetected;
    this.onStatus = onStatus || (() => {});
    this.running = false;
    this.stream = null;
    this.rafId = null;
    this.html5Qr = null;
  }

  async start() {
    installPlayGuard();
    this.stop();
    this.running = true;

    // 1. Prøv native BarcodeDetector hvor understøttet
    if ("BarcodeDetector" in window && navigator.mediaDevices?.getUserMedia) {
      try {
        const supported = await window.BarcodeDetector.getSupportedFormats();
        const wanted = ["ean_13", "ean_8", "upc_a", "upc_e", "code_128"].filter((f) => supported.includes(f));
        if (wanted.length > 0) {
          this.onStatus("Starter kamera (indbygget scanner)...");
          const detector = new window.BarcodeDetector({ formats: wanted });
          let stream = await openCamera();
          // Første gang kendes kameranavne først efter tilladelse: vælg hovedkameraet og åbn igen hvis nødvendigt.
          if (!preferredBackCameraId) {
            const id = await pickBackCamera();
            const current = stream.getVideoTracks()[0]?.getSettings?.().deviceId;
            if (id && current && id !== current) {
              stream.getTracks().forEach((t) => t.stop());
              stream = await openCamera();
            }
          }
          if (!this.running) {
            stream.getTracks().forEach((track) => track.stop());
            return;
          }
          this.stream = stream;
          await resetCameraZoom(stream);
          if (!this.running) return;
          this.containerEl.innerHTML = "";
          const video = document.createElement("video");
          video.setAttribute("playsinline", "true");
          video.muted = true;
          video.srcObject = stream;
          video.className = "scanner-video";
          this.containerEl.appendChild(video);
          addScannerFrame(this.containerEl);
          await video.play().catch(() => {});
          this.onStatus("Hold stregkoden roligt i rammen.");

          const tick = async () => {
            if (!this.running) return;
            try {
              const codes = await detector.detect(video);
              if (codes && codes.length > 0 && codes[0].rawValue) {
                const val = codes[0].rawValue;
                this.stop();
                this.onDetected(val);
                return;
              }
            } catch {
              // Ignorer enkelt frame-fejl
            }
            this.rafId = requestAnimationFrame(tick);
          };
          this.rafId = requestAnimationFrame(tick);
          return;
        }
      } catch {
        // Fald tilbage til html5-qrcode
      }
    }

    // 2. Fallback til lokalt bundlet html5-qrcode (virker også på iOS Safari og uden BarcodeDetector)
    if (window.Html5Qrcode) {
      try {
        this.onStatus("Starter kamera...");
        this.containerEl.innerHTML = "";
        const readerId = "html5qr-reader-inner";
        const div = document.createElement("div");
        div.id = readerId;
        this.containerEl.appendChild(div);

        const qr = new window.Html5Qrcode(readerId);
        this.html5Qr = qr;
        await qr.start(
          { facingMode: "environment" },
          { fps: 10, videoConstraints: cameraConstraints(await pickBackCamera()) },
          (decodedText) => {
            if (!this.running) return;
            this.stop();
            this.onDetected(decodedText);
          },
          () => {}
        );
        if (!this.running) return;
        div.classList.add("scanner-fallback");
        await resetCameraZoom(div.querySelector("video")?.srcObject);
        if (this.running) addScannerFrame(div);
        this.onStatus("Hold stregkoden roligt i rammen.");
        return;
      } catch (err) {
        this.onStatus("Kameraet kunne ikke åbnes. Indtast stregkoden manuelt herunder.");
        this.running = false;
        return;
      }
    }

    this.onStatus("Kamera-scanning understøttes ikke i denne browser. Indtast stregkoden manuelt.");
    this.running = false;
  }

  stop() {
    this.running = false;
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.stream) {
      for (const track of this.stream.getTracks()) track.stop();
      this.stream = null;
    }
    if (this.html5Qr) {
      const q = this.html5Qr;
      this.html5Qr = null;
      q.stop().then(() => q.clear()).catch(() => {});
    }
    if (this.containerEl) {
      // Sæt video på pause før den fjernes, så play() ikke afbrydes med en fejl.
      this.containerEl.querySelectorAll("video").forEach((v) => {
        try { v.pause(); v.srcObject = null; } catch (_) {}
      });
      this.containerEl.innerHTML = "";
    }
  }
}
