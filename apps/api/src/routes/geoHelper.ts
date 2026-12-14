import { calculateHaversineKm } from '@tokoku/shared/engine';

export interface GeocodeResult {
  latitude: number;
  longitude: number;
  displayName: string;
}

export interface RoadDistanceResult {
  distanceKm: number;
  source: 'OSRM_ROAD' | 'HAVERSINE_ESTIMATE';
  durationMinutes?: number;
}

const USER_AGENT = 'TokokuUMKM/1.0 (Indonesian UMKM Storefront & Shipping Estimator)';
const FETCH_TIMEOUT_MS = 4500;

async function fetchJsonWithTimeout<T>(url: string): Promise<T | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent': USER_AGENT,
        'Accept-Language': 'id,en;q=0.8',
        Accept: 'application/json',
      },
      signal: controller.signal,
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Geocodes a free-text Indonesian address via OpenStreetMap Nominatim.
 * Retries with a broader city/district hint if the exact house/gang number isn't indexed.
 */
export async function geocodeIndonesianAddress(
  address: string,
  cityHint?: string
): Promise<GeocodeResult | null> {
  const clean = address.trim();
  if (clean.length < 3) return null;

  const queries: string[] = [];
  const hasCity = cityHint && clean.toLowerCase().includes(cityHint.trim().toLowerCase());
  queries.push(hasCity || !cityHint ? `${clean}, Indonesia` : `${clean}, ${cityHint}, Indonesia`);

  // Fallback query: strip RT/RW, house numbers ("No. 12"), and extra punctuation if exact lookup misses
  const simplified = clean
    .replace(/\b(rt|rw|no|blok|kav|gang|gg)\.?\s*[0-9a-z/-]+/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (simplified.length >= 3 && simplified.toLowerCase() !== clean.toLowerCase()) {
    queries.push(
      cityHint && !simplified.toLowerCase().includes(cityHint.trim().toLowerCase())
        ? `${simplified}, ${cityHint}, Indonesia`
        : `${simplified}, Indonesia`
    );
  }

  for (const q of queries) {
    const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&countrycodes=id&limit=1&q=${encodeURIComponent(q)}`;
    const rows = await fetchJsonWithTimeout<
      Array<{ lat?: string; lon?: string; display_name?: string }>
    >(url);
    const first = Array.isArray(rows) ? rows[0] : undefined;
    if (first?.lat && first?.lon) {
      const latitude = Number(first.lat);
      const longitude = Number(first.lon);
      if (Number.isFinite(latitude) && Number.isFinite(longitude)) {
        return {
          latitude,
          longitude,
          displayName: first.display_name || clean,
        };
      }
    }
  }

  return null;
}

/**
 * Reverse-geocodes GPS coordinates into a human-readable Indonesian address.
 */
export async function reverseGeocodeIndonesianCoords(
  latitude: number,
  longitude: number
): Promise<string | null> {
  const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${encodeURIComponent(
    String(latitude)
  )}&lon=${encodeURIComponent(String(longitude))}&zoom=17`;
  const data = await fetchJsonWithTimeout<{ display_name?: string }>(url);
  return data?.display_name?.trim() || null;
}

/**
 * Computes road distance between two coordinates via OSRM public driving router,
 * gracefully falling back to road-adjusted Haversine (straight-line * 1.25).
 */
export async function computeRoadDistanceKm(
  fromLat: number,
  fromLon: number,
  toLat: number,
  toLon: number
): Promise<RoadDistanceResult> {
  const straightKm = calculateHaversineKm(fromLat, fromLon, toLat, toLon);
  const fallbackKm = Math.round(straightKm * 1.25 * 10) / 10;

  // Skip external routing call for identical/overlapping coordinates
  if (straightKm < 0.05) {
    return { distanceKm: 0.1, source: 'HAVERSINE_ESTIMATE', durationMinutes: 2 };
  }

  const url = `https://router.project-osrm.org/route/v1/driving/${fromLon},${fromLat};${toLon},${toLat}?overview=false`;
  const data = await fetchJsonWithTimeout<{
    code?: string;
    routes?: Array<{ distance?: number; duration?: number }>;
  }>(url);

  const route = data?.code === 'Ok' ? data.routes?.[0] : undefined;
  if (route && typeof route.distance === 'number' && Number.isFinite(route.distance)) {
    const distanceKm = Math.max(0.1, Math.round((route.distance / 1000) * 10) / 10);
    const durationMinutes =
      typeof route.duration === 'number' && Number.isFinite(route.duration)
        ? Math.max(1, Math.round(route.duration / 60))
        : undefined;
    return { distanceKm, source: 'OSRM_ROAD', durationMinutes };
  }

  return {
    distanceKm: Math.max(0.1, fallbackKm),
    source: 'HAVERSINE_ESTIMATE',
  };
}
