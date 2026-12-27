import { DomainError, type KnownCity } from "./types";

export interface Coordinates {
  lat: number;
  lng: number;
}

/**
 * Representative centroids computed from the 20 restaurants per city in data/restaurants.json.
 * Used as default coordinates when a profile/eval token omits explicit lat/lng.
 */
export const CITY_DEFAULT_COORDS: Readonly<Record<KnownCity, Coordinates>> = {
  Bengaluru: { lat: 12.96801, lng: 77.5871 },
  Chennai: { lat: 13.06893, lng: 80.27467 },
  Delhi: { lat: 28.62248, lng: 77.21457 },
  Hyderabad: { lat: 17.38923, lng: 78.48036 },
  Mumbai: { lat: 19.05897, lng: 72.87822 },
  Pune: { lat: 18.51159, lng: 73.87447 },
};

const CITY_LOOKUP: ReadonlyMap<string, KnownCity> = new Map(
  (Object.keys(CITY_DEFAULT_COORDS) as KnownCity[]).map((city) => [city.toLowerCase(), city]),
);

export function normalizeCityName(raw: string): KnownCity | null {
  return CITY_LOOKUP.get(raw.trim().toLowerCase()) ?? null;
}

export function getDefaultCoordsForCity(rawCity: string): { city: KnownCity; coords: Coordinates } {
  const canonical = normalizeCityName(rawCity);
  if (!canonical) {
    throw new DomainError(
      "UNKNOWN_CITY",
      `Unsupported city "${rawCity}". Available cities: ${Object.keys(CITY_DEFAULT_COORDS).join(", ")}.`,
      400,
    );
  }
  return { city: canonical, coords: CITY_DEFAULT_COORDS[canonical] };
}

const EARTH_RADIUS_KM = 6371;
const AVG_SPEED_KMH = 25;
const HANDOFF_BUFFER_MIN = 5;
const MIN_TRAVEL_MIN = 5;

function toRadians(degrees: number): number {
  return (degrees * Math.PI) / 180;
}

export function haversineDistanceKm(a: Coordinates, b: Coordinates): number {
  const dLat = toRadians(b.lat - a.lat);
  const dLng = toRadians(b.lng - a.lng);
  const lat1 = toRadians(a.lat);
  const lat2 = toRadians(b.lat);

  const sinDLat = Math.sin(dLat / 2);
  const sinDLng = Math.sin(dLng / 2);
  const h = sinDLat * sinDLat + Math.cos(lat1) * Math.cos(lat2) * sinDLng * sinDLng;
  const c = 2 * Math.atan2(Math.sqrt(h), Math.sqrt(Math.max(0, 1 - h)));
  return Math.round(EARTH_RADIUS_KM * c * 100) / 100;
}

export function estimateTravelMinutes(distanceKm: number): number {
  if (distanceKm <= 0) return MIN_TRAVEL_MIN;
  const raw = Math.ceil((distanceKm / AVG_SPEED_KMH) * 60) + HANDOFF_BUFFER_MIN;
  return Math.max(MIN_TRAVEL_MIN, raw);
}

export function estimateDeliveryEtaMinutes(
  prepMinutes: number,
  restaurantCoords: Coordinates,
  userCoords: Coordinates,
): { distance_km: number; travel_minutes: number; eta_minutes: number } {
  const distanceKm = haversineDistanceKm(restaurantCoords, userCoords);
  const travelMinutes = estimateTravelMinutes(distanceKm);
  return {
    distance_km: distanceKm,
    travel_minutes: travelMinutes,
    eta_minutes: Math.max(0, Math.round(prepMinutes)) + travelMinutes,
  };
}

export const MAX_CITY_RADIUS_KM = 60;

const CITY_ALIASES: Readonly<Record<string, KnownCity>> = {
  bengaluru: "Bengaluru",
  bangalore: "Bengaluru",
  chennai: "Chennai",
  madras: "Chennai",
  delhi: "Delhi",
  "new delhi": "Delhi",
  hyderabad: "Hyderabad",
  mumbai: "Mumbai",
  bombay: "Mumbai",
  pune: "Pune",
};

/**
 * Checks whether address text mentions another known dataset city (without mentioning
 * the selected city) or whether coordinates sit > 60 km from the selected city center.
 */
export function findCityMismatch(input: {
  city: KnownCity;
  address: string;
  lat?: number;
  lng?: number;
}): { mismatch: boolean; message: string | null; conflicting_city?: KnownCity; distance_km?: number } {
  const lowerAddress = input.address.toLowerCase();
  const mentionedCities = new Set<KnownCity>();

  for (const [alias, canonical] of Object.entries(CITY_ALIASES)) {
    const re = new RegExp(`\\b${alias}\\b`, "i");
    if (re.test(lowerAddress)) {
      mentionedCities.add(canonical);
    }
  }

  if (mentionedCities.size > 0 && !mentionedCities.has(input.city)) {
    const otherCity = [...mentionedCities][0]!;
    return {
      mismatch: true,
      conflicting_city: otherCity,
      message: `Your delivery address mentions ${otherCity}, which disagrees with your selected city (${input.city}). Update the address or change the selected city to match.`,
    };
  }

  if (input.lat !== undefined && input.lng !== undefined) {
    const center = CITY_DEFAULT_COORDS[input.city];
    const distKm = haversineDistanceKm(center, { lat: input.lat, lng: input.lng });
    if (distKm > MAX_CITY_RADIUS_KM) {
      return {
        mismatch: true,
        distance_km: distKm,
        message: `The coordinates (${input.lat.toFixed(4)}, ${input.lng.toFixed(4)}) are ${distKm} km from ${input.city}, outside the ${MAX_CITY_RADIUS_KM} km city limit.`,
      };
    }
  }

  return { mismatch: false, message: null };
}

export function assertCityConsistency(input: {
  city: KnownCity;
  address: string;
  lat?: number;
  lng?: number;
}): void {
  const result = findCityMismatch(input);
  if (result.mismatch) {
    throw new DomainError("VALIDATION_ERROR", result.message ?? "Address does not match selected city.", 400, {
      city: input.city,
      ...(result.conflicting_city ? { conflicting_city: result.conflicting_city } : {}),
      ...(result.distance_km !== undefined ? { distance_km: result.distance_km } : {}),
    });
  }
}
