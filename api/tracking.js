const API_KEY = process.env.RAJAONGKIR_API_KEY;
const BASE_URL = process.env.BASE_URL;

// OPTIONAL: Simple cache in memory (TTL 60 detik)
const cache = new Map();
const CACHE_TTL = 60 * 1000; // ms

// Couriers that require last digits of recipient's phone number
const COURIER_PHONE_DIGITS = {
  jne: 5, // JNE: last 5 digits
  "j&t": 4, // J&T Express: last 4 digits
  jnt: 4, // J&T Express (alias)
  sentral: 4, // Sentral Cargo: last 4 digits
};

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
