import { PlannerLocation } from "./types";

interface OpenMeteoResult {
  id: number;
  name: string;
  latitude: number;
  longitude: number;
  elevation?: number;
  timezone?: string;
  country?: string;
  admin1?: string;
}

export interface PlaceSearchResult extends PlannerLocation {
  id: number;
}

/** Searches Open-Meteo's GeoNames-backed index for a human-readable place name. */
export const searchPlaces = async (query: string, signal?: AbortSignal): Promise<PlaceSearchResult[]> => {
  const search = query.trim();
  if (search.length < 2) return [];

  const params = new URLSearchParams({ name: search, count: "8", language: "en", format: "json" });
  const response = await fetch(`https://geocoding-api.open-meteo.com/v1/search?${params}`, { signal });
  if (!response.ok) throw new Error(`Place search returned ${response.status}`);

  const data = await response.json() as { results?: OpenMeteoResult[] };
  return (data.results ?? []).map((result) => {
    const region = [result.admin1, result.country].filter(Boolean).join(", ");
    return {
      id: result.id,
      name: result.name,
      region,
      latitude: result.latitude,
      longitude: result.longitude,
      elevation: Math.round(result.elevation ?? 0),
      bortle: 5,
      timezone: result.timezone || "UTC",
    };
  });
};
