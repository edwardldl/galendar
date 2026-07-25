import tzLookup from "tz-lookup";
import { PlannerLocation } from "./types";

export const resolveTimeZone = (latitude: number, longitude: number): string => {
  try {
    return tzLookup(latitude, longitude);
  } catch {
    return "UTC";
  }
};

export const makeLocation = (
  location: Omit<PlannerLocation, "timezone">
): PlannerLocation => ({
  ...location,
  timezone: resolveTimeZone(location.latitude, location.longitude),
});

export const fetchDeviceLocation = (): Promise<PlannerLocation> => new Promise((resolve, reject) => {
  if (typeof navigator === "undefined" || !navigator.geolocation) {
    reject(new Error("Device location is unavailable"));
    return;
  }

  navigator.geolocation.getCurrentPosition(
    ({ coords }) => resolve(makeLocation({
      name: "Current location",
      region: "Device location",
      latitude: Number(coords.latitude.toFixed(5)),
      longitude: Number(coords.longitude.toFixed(5)),
      elevation: Number.isFinite(coords.altitude) ? Math.round(coords.altitude as number) : 0,
      bortle: 5,
    })),
    () => reject(new Error("Device location permission was not granted")),
    { enableHighAccuracy: false, timeout: 8_000, maximumAge: 300_000 },
  );
});

/**
 * Uses a coarse IP location only as a convenience fallback. GPS remains the preferred source.
 */
export const fetchIpLocation = async (): Promise<PlannerLocation> => {
  const response = await fetch("https://ipwho.is/");
  const data = await response.json();

  if (!response.ok || !data.success || typeof data.latitude !== "number" || typeof data.longitude !== "number") {
    throw new Error("Unable to retrieve an IP-based location");
  }

  const city = data.city || "Current location";
  const region = data.region || data.country || "IP estimate";
  return makeLocation({
    name: `${city}, ${region}`,
    latitude: Number(data.latitude.toFixed(4)),
    longitude: Number(data.longitude.toFixed(4)),
    elevation: 0,
    bortle: 5,
    region,
  });
};
