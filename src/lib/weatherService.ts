import { DailyAstroMetrics, scoreTimeline, SkySample } from "./astroEngine";
import { weatherTimeKey } from "./time";

export interface WeatherForecast {
  timezone: string;
  cloudCoverByHour: Record<string, number>;
  fetchedAt: number;
}

export interface WeatherAdjustedMetrics {
  nightScore: number;
  peakScore: number;
  hasForecast: boolean;
  timeline: SkySample[];
}

/** Fetches up to 16 days of hourly cloud cover in the observing site's local timezone. */
export const fetchCloudForecast = async (
  latitude: number,
  longitude: number,
  timezone: string
): Promise<WeatherForecast> => {
  const params = new URLSearchParams({
    latitude: String(latitude),
    longitude: String(longitude),
    hourly: "cloud_cover",
    timezone,
    forecast_days: "16",
  });
  const response = await fetch(`https://api.open-meteo.com/v1/forecast?${params}`);
  if (!response.ok) throw new Error(`Weather service returned ${response.status}`);

  const data = await response.json();
  if (!Array.isArray(data.hourly?.time) || !Array.isArray(data.hourly?.cloud_cover)) {
    throw new Error("Weather service did not return hourly cloud cover");
  }

  const cloudCoverByHour: Record<string, number> = {};
  data.hourly.time.forEach((time: string, index: number) => {
    cloudCoverByHour[time] = Math.min(1, Math.max(0, Number(data.hourly.cloud_cover[index]) / 100));
  });

  return { timezone: data.timezone || timezone, cloudCoverByHour, fetchedAt: Date.now() };
};

/**
 * Clouds are a separate, explicitly-labelled layer. Missing forecast data leaves
 * the astronomical score unchanged instead of silently treating it as clear.
 */
export const applyCloudForecast = (
  metrics: DailyAstroMetrics,
  forecast: WeatherForecast | null
): WeatherAdjustedMetrics => {
  if (!forecast) {
    return { nightScore: metrics.nightScore, peakScore: metrics.peakScore, hasForecast: false, timeline: metrics.timeline };
  }

  let hasForecast = false;
  const timeline = metrics.timeline.map((sample) => {
    const cloudCover = forecast.cloudCoverByHour[weatherTimeKey(sample.time, metrics.timezone)];
    if (cloudCover === undefined) return sample;
    hasForecast = true;
    return { ...sample, score: Math.round(sample.score * Math.pow(1 - cloudCover, 2)) };
  });

  if (!hasForecast) {
    return { nightScore: metrics.nightScore, peakScore: metrics.peakScore, hasForecast: false, timeline: metrics.timeline };
  }

  const summary = scoreTimeline(timeline);
  return { ...summary, hasForecast: true, timeline };
};
