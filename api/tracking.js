const API_KEY = process.env.RAJAONGKIR_API_KEY;
const BASE_URL = process.env.BASE_URL;

// OPTIONAL: Simple cache in memory (TTL 60 detik)
const cache = new Map();
const CACHE_TTL = 60 * 1000; // ms

// Couriers that require last digits of recipient's phone number.
// J&T (jnt) does NOT require it — if provided it is still forwarded upstream.
const COURIER_PHONE_DIGITS = {
  jne: 5, // JNE: last 5 digits
  sentral: 4, // Sentral Cargo: last 4 digits
};

// Sample (demo) waybills for the Shopify App Store review.
//
// App Store requirement 4.5.4 asks for sample AWB numbers per carrier in the
// testing instructions. Real waybills stop resolving once the carrier purges
// them (roughly 30-90 days), which would fail a review that happens weeks
// after submission. These sentinel numbers always resolve, with a manifest
// generated relative to today so the timeline never looks stale.
//
// They are inert for real traffic: only an exact match on one of these strings
// reaches this branch, and the number itself is prefixed DEMO so the demo data
// is recognizable as such on screen.
const SAMPLE_AWBS = {
  tiki: "DEMOTIKI00000001",
  jnt: "DEMOJNT000000001",
  sicepat: "DEMOSICEPAT00001",
  ninja: "DEMONINJA0000001",
  lion: "DEMOLION00000001",
  sap: "DEMOSAP000000001",
  wahana: "DEMOWAHANA000001",
  pos: "DEMOPOS000000001",
  jne: "DEMOJNE000000001",
};

const COURIER_NAMES = {
  tiki: "TIKI",
  jnt: "J&T Express",
  sicepat: "SiCepat Express",
  ninja: "Ninja Xpress",
  lion: "Lion Parcel",
  sap: "SAP Express",
  wahana: "Wahana",
  pos: "Pos Indonesia",
  jne: "JNE",
};

// Manifest steps, as hours before "now" — always in the past, so the demo
// shipment reads as delivered whenever the reviewer opens it.
const SAMPLE_MANIFEST = [
  { hoursAgo: 72, city: "JAKARTA", description: "SHIPMENT RECEIVED BY COURIER" },
  { hoursAgo: 66, city: "JAKARTA", description: "PROCESSED AT ORIGIN SORTING CENTER" },
  { hoursAgo: 44, city: "JAKARTA", description: "DEPARTED FROM ORIGIN GATEWAY" },
  { hoursAgo: 20, city: "SURABAYA", description: "ARRIVED AT DESTINATION HUB" },
  { hoursAgo: 8, city: "SURABAYA", description: "WITH DELIVERY COURIER" },
  { hoursAgo: 3, city: "SURABAYA", description: "DELIVERED TO RECEIVER" },
];

// RajaOngkir reports manifest timestamps in WIB (UTC+7); match that so the
// storefront widget renders the same kind of dates it gets from live data.
function toWib(date) {
  const wib = new Date(date.getTime() + 7 * 60 * 60 * 1000).toISOString();
  return { manifest_date: wib.slice(0, 10), manifest_time: wib.slice(11, 19) };
}

// Build a RajaOngkir-shaped response for a sample waybill.
function buildSampleResponse(courier, awbNumber) {
  const now = Date.now();
  const manifest = SAMPLE_MANIFEST.map((step) => ({
    ...toWib(new Date(now - step.hoursAgo * 60 * 60 * 1000)),
    manifest_description: step.description,
    city_name: step.city,
  }));

  return {
    meta: { message: "Sample tracking data (demo waybill)", code: 200, status: "success" },
    data: {
      demo: true,
      summary: {
        courier_code: courier,
        courier_name: COURIER_NAMES[courier] || courier.toUpperCase(),
        waybill_number: awbNumber,
        service_code: "DEMO",
        waybill_date: manifest[0].manifest_date,
        shipper_name: "DEMO SHIPPER",
        receiver_name: "DEMO RECEIVER",
        origin: "JAKARTA",
        destination: "SURABAYA",
        status: "DELIVERED",
      },
      manifest,
    },
  };
}

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, key");

  // CORS preflight
  if (req.method === "OPTIONS") return res.status(200).end();

  if (req.method !== "POST") {
    return res
      .status(405)
      .json({ success: false, error: "Only POST allowed." });
  }

  // Ambil AWB, courier, dan last_phone_number dari body
  const { awb, courier, waybill, last_phone_number } = req.body || {};

  const awbNumber = awb || waybill;
  if (!awbNumber || !courier) {
    return res
      .status(400)
      .json({ success: false, error: "AWB and courier required." });
  }

  // Validate last_phone_number for couriers that require it
  const courierLower = courier.toLowerCase();
  const requiredDigits = COURIER_PHONE_DIGITS[courierLower];

  if (requiredDigits) {
    if (!last_phone_number) {
      return res.status(400).json({
        success: false,
        error: `Courier "${courier}" requires the last ${requiredDigits} digits of the recipient's phone number (last_phone_number).`,
      });
    }

    const phoneStr = String(last_phone_number);
    if (!/^\d+$/.test(phoneStr) || phoneStr.length !== requiredDigits) {
      return res.status(400).json({
        success: false,
        error: `last_phone_number must be exactly ${requiredDigits} digits for courier "${courier}".`,
      });
    }
  }

  // Sample waybill for App Store review — answered locally, never forwarded
  // upstream. Placed after the phone check on purpose so the JNE sample still
  // exercises the 5-digit verification the real JNE flow requires.
  if (SAMPLE_AWBS[courierLower] === String(awbNumber).trim().toUpperCase()) {
    return res.status(200).json(buildSampleResponse(courierLower, SAMPLE_AWBS[courierLower]));
  }

  // CACHE: Key unik per AWB-courier-phone
  const cacheKey = `${awbNumber}-${courier}-${last_phone_number || ""}`;
  const now = Date.now();
  const cached = cache.get(cacheKey);
  if (cached && now - cached.timestamp < CACHE_TTL) {
    return res.status(200).json(cached.data);
  }

  // Susun URL dengan query params
  let url = `${BASE_URL}?awb=${encodeURIComponent(awbNumber)}&courier=${encodeURIComponent(courier)}`;
  if (last_phone_number) {
    url += `&last_phone_number=${encodeURIComponent(last_phone_number)}`;
  }

  try {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        key: API_KEY,
        accept: "application/json",
      },
    });

    const data = await response.json();

    // Success
    if (data.meta && data.meta.code === 200) {
      // Cache result
      cache.set(cacheKey, { timestamp: now, data });
      return res.status(200).json(data);
    } else {
      // Error dari RajaOngkir
      return res.status(data.meta?.code || 400).json(data);
    }
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: "Failed to fetch tracking info.",
      detail: error.message,
    });
  }
}
