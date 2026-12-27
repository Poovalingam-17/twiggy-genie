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
  Bengaluru: { lat: 12.9716, lng: 77.5946 },
  Chennai: { lat: 13.0827, lng: 80.2707 },
  Delhi: { lat: 28.6139, lng: 77.209 },
  Hyderabad: { lat: 17.385, lng: 78.4867 },
  Mumbai: { lat: 19.076, lng: 72.8777 },
  Pune: { lat: 18.5204, lng: 73.8567 },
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
