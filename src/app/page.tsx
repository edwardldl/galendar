"use client";

import {
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Cloud,
  Compass,
  Crosshair,
  MapPin,
  Moon,
  Plus,
  Settings2,
  Sun,
  Telescope,
  Timer,
  Trash2,
} from "lucide-react";
import dynamic from "next/dynamic";
import { FormEvent, ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DailyAstroMetrics, SkySample, calculateDailyMetrics } from "../lib/astroEngine";
import { PlaceSearch } from "../components/PlaceSearch";
import type { GlobeLocation } from "../components/GlobePicker";
import { cacheMetrics, getCachedMetrics, getCacheKey } from "../lib/db";
import { darkSkySites } from "../lib/darkSkySites";
import { fetchDeviceLocation, fetchIpLocation, makeLocation } from "../lib/locationService";
import { dateKeyInTimeZone, formatMonth, formatSiteDate, formatSiteTime } from "../lib/time";
import { PlannerLocation, PlannerSettings } from "../lib/types";
import { WeatherForecast, applyCloudForecast, fetchCloudForecast } from "../lib/weatherService";

const savedLocationsKey = "galendar:saved-locations";
const activeLocationKey = "galendar:active-location";
const currentLocationId = "current-location";
const defaultLocationIds = new Set(["mauna-kea", "aoraki"]);
const retiredDefaultLocationIds = new Set(darkSkySites.map((site) => site.id).filter((id) => !defaultLocationIds.has(id)));
const featuredLocations: GlobeLocation[] = darkSkySites
  .filter((site) => defaultLocationIds.has(site.id))
  .map(({ id, ...location }) => ({ id, ...location }));
const initialLocation = featuredLocations[0];
const GlobePicker = dynamic(() => import("../components/GlobePicker").then((module) => module.GlobePicker), { ssr: false });

const monthKeyFor = (date: string) => date.slice(0, 7);
const shiftMonth = (monthKey: string, amount: number) => {
  const [year, month] = monthKey.split("-").map(Number);
  const value = new Date(Date.UTC(year, month - 1 + amount, 1));
  return `${value.getUTCFullYear()}-${String(value.getUTCMonth() + 1).padStart(2, "0")}`;
};
const monthDates = (monthKey: string) => {
  const [year, month] = monthKey.split("-").map(Number);
  const days = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return Array.from({ length: days }, (_, index) => `${monthKey}-${String(index + 1).padStart(2, "0")}`);
};
const scoreTone = (score: number) => (score >= 70 ? "excellent" : score >= 45 ? "good" : score >= 20 ? "limited" : "poor");
const scoreLabel = (score: number) => (score >= 70 ? "Excellent" : score >= 45 ? "Good" : score >= 20 ? "Limited" : "Poor");
const compassPoint = (azimuth: number) => ["N", "NE", "E", "SE", "S", "SW", "W", "NW"][Math.round(azimuth / 45) % 8];

const isSavedLocation = (value: unknown): value is GlobeLocation => {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<GlobeLocation>;
  return typeof candidate.id === "string"
    && typeof candidate.name === "string"
    && typeof candidate.latitude === "number"
    && typeof candidate.longitude === "number"
    && typeof candidate.elevation === "number"
    && typeof candidate.bortle === "number"
    && typeof candidate.timezone === "string";
};

function Metric({ icon, label, value }: { icon: ReactNode; label: string; value: string }) {
  return <div className="metric"><span className="metric-icon">{icon}</span><span><small>{label}</small><strong>{value}</strong></span></div>;
}

function BestTimes({ samples, timezone }: { samples: SkySample[]; timezone: string }) {
  const bestSamples = [...samples]
    .filter((sample) => sample.isObservable && sample.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 4);

  if (!bestSamples.length) return <p className="empty-state">There is no moonless, astronomical-dark Core window for this date and horizon setting.</p>;

  return <div className="best-times">{bestSamples.map((sample) => <div key={sample.time.toISOString()}><span>{formatSiteTime(sample.time, timezone)}</span><strong>{sample.score}</strong><small>{Math.round(sample.coreAltitude)}° · {compassPoint(sample.coreAzimuth)}</small></div>)}</div>;
}

export default function Home() {
  const [savedLocations, setSavedLocations] = useState<GlobeLocation[]>(featuredLocations);
  const [activeLocationId, setActiveLocationId] = useState(initialLocation.id);
  const [location, setLocation] = useState<PlannerLocation>(initialLocation);
  const [settings, setSettings] = useState<PlannerSettings>({ horizonThreshold: 10, bortleScale: initialLocation.bortle, focalLength: 14, cropFactor: 1 });
  const [selectedDate, setSelectedDate] = useState(() => dateKeyInTimeZone(new Date(), initialLocation.timezone));
  const [visibleMonth, setVisibleMonth] = useState(() => monthKeyFor(dateKeyInTimeZone(new Date(), initialLocation.timezone)));
  const [monthlyMetrics, setMonthlyMetrics] = useState<DailyAstroMetrics[]>([]);
  const [selectedMetrics, setSelectedMetrics] = useState<DailyAstroMetrics | null>(null);
  const [calendarLoading, setCalendarLoading] = useState(true);
  const [nightLoading, setNightLoading] = useState(true);
  const [weatherEnabled, setWeatherEnabled] = useState(false);
  const [weather, setWeather] = useState<WeatherForecast | null>(null);
  const [weatherMessage, setWeatherMessage] = useState("");
  const [offline, setOffline] = useState(false);
  const [customName, setCustomName] = useState("");
  const [customLatitude, setCustomLatitude] = useState("");
  const [customLongitude, setCustomLongitude] = useState("");
  const [locationsRestored, setLocationsRestored] = useState(false);
  const [deviceLocationLoading, setDeviceLocationLoading] = useState(false);
  const [locationMessage, setLocationMessage] = useState("");
  const ipLocationRequest = useRef<Promise<PlannerLocation> | null>(null);

  const chooseLocation = useCallback((site: GlobeLocation) => {
    setLocation(site);
    setActiveLocationId(site.id);
    setSettings((current) => ({ ...current, bortleScale: site.bortle }));
    setWeather(null);
  }, []);

  const saveCurrentLocation = useCallback((site: PlannerLocation) => {
    const currentLocation: GlobeLocation = { ...site, id: currentLocationId };
    setSavedLocations((current) => [currentLocation, ...current.filter((saved) => saved.id !== currentLocationId)]);
    chooseLocation(currentLocation);
  }, [chooseLocation]);

  useEffect(() => {
    try {
      const stored = JSON.parse(window.localStorage.getItem(savedLocationsKey) ?? "[]") as unknown;
      const restored = Array.isArray(stored)
        ? stored.filter(isSavedLocation).filter((site) => !retiredDefaultLocationIds.has(site.id))
        : [];
      if (restored.length) {
        setSavedLocations(restored);
        const savedActiveId = window.localStorage.getItem(activeLocationKey);
        chooseLocation(restored.find((site) => site.id === savedActiveId) ?? restored[0]);
      }
    } catch {
      // A malformed local cache should never block a fresh local plan.
    } finally {
      setLocationsRestored(true);
    }
  }, [chooseLocation]);

  useEffect(() => {
    if (!locationsRestored) return;
    window.localStorage.setItem(savedLocationsKey, JSON.stringify(savedLocations));
  }, [locationsRestored, savedLocations]);

  useEffect(() => {
    if (!locationsRestored) return;
    let cancelled = false;
    ipLocationRequest.current ??= fetchIpLocation();
    ipLocationRequest.current
      .then((ipLocation) => {
        if (cancelled) return;
        saveCurrentLocation({
          ...ipLocation,
          name: "Current location",
          region: `${ipLocation.name} · IP estimate`,
        });
      })
      .catch(() => {
        // Offline mode can continue with the featured observing locations.
      });
    return () => { cancelled = true; };
  }, [locationsRestored, saveCurrentLocation]);

  useEffect(() => {
    if (locationsRestored) window.localStorage.setItem(activeLocationKey, activeLocationId);
  }, [activeLocationId, locationsRestored]);

  const loadPrediction = useCallback(async (date: string) => {
    const key = getCacheKey(location.latitude, location.longitude, location.elevation, location.timezone, settings.bortleScale, settings.horizonThreshold, date);
    const cached = await getCachedMetrics(key);
    if (cached) return cached;
    const prediction = calculateDailyMetrics(date, location, settings);
    void cacheMetrics(key, prediction);
    return prediction;
  }, [location, settings]);

  useEffect(() => {
    const updateConnection = () => {
      const disconnected = !navigator.onLine;
      setOffline(disconnected);
      if (disconnected) setWeatherEnabled(false);
    };
    updateConnection();
    window.addEventListener("online", updateConnection);
    window.addEventListener("offline", updateConnection);
    return () => {
      window.removeEventListener("online", updateConnection);
      window.removeEventListener("offline", updateConnection);
    };
  }, []);

  useEffect(() => {
    if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => undefined);
  }, []);

  useEffect(() => {
    let cancelled = false;
    setNightLoading(true);
    loadPrediction(selectedDate)
      .then((prediction) => { if (!cancelled) setSelectedMetrics(prediction); })
      .finally(() => { if (!cancelled) setNightLoading(false); });
    return () => { cancelled = true; };
  }, [loadPrediction, selectedDate]);

  useEffect(() => {
    let cancelled = false;
    setCalendarLoading(true);
    setMonthlyMetrics([]);
    const populateMonth = async () => {
      const predictions: DailyAstroMetrics[] = [];
      for (const date of monthDates(visibleMonth)) {
        if (cancelled) return;
        predictions.push(await loadPrediction(date));
        await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
      }
      if (!cancelled) {
        setMonthlyMetrics(predictions);
        setCalendarLoading(false);
      }
    };
    void populateMonth();
    return () => { cancelled = true; };
  }, [loadPrediction, visibleMonth]);

  useEffect(() => {
    let cancelled = false;
    if (!weatherEnabled || offline) {
      setWeather(null);
      return;
    }
    setWeatherMessage("");
    fetchCloudForecast(location.latitude, location.longitude, location.timezone)
      .then((forecast) => { if (!cancelled) setWeather(forecast); })
      .catch(() => { if (!cancelled) setWeatherMessage("Cloud forecasts are unavailable, so astronomy-only ratings are shown."); });
    return () => { cancelled = true; };
  }, [location.latitude, location.longitude, location.timezone, offline, weatherEnabled]);

  const addLocation = useCallback((site: PlannerLocation, preferredId?: string) => {
    const duplicate = savedLocations.find((item) => Math.abs(item.latitude - site.latitude) < 0.0001 && Math.abs(item.longitude - site.longitude) < 0.0001);
    const saved = duplicate ?? {
      ...site,
      id: preferredId ?? `pin-${site.latitude.toFixed(4)}-${site.longitude.toFixed(4)}-${Date.now().toString(36)}`,
    };
    if (!duplicate) setSavedLocations((current) => [...current, saved]);
    chooseLocation(saved);
    return saved;
  }, [chooseLocation, savedLocations]);

  const selectLocation = useCallback((id: string) => {
    const site = savedLocations.find((item) => item.id === id);
    if (site) chooseLocation(site);
  }, [chooseLocation, savedLocations]);

  const removeLocation = (id: string) => {
    if (id === currentLocationId || savedLocations.length <= 1) return;
    const remaining = savedLocations.filter((site) => site.id !== id);
    setSavedLocations(remaining);
    if (id === activeLocationId) chooseLocation(remaining[0]);
  };

  const updateDeviceLocation = async () => {
    setDeviceLocationLoading(true);
    setLocationMessage("");
    try {
      saveCurrentLocation(await fetchDeviceLocation());
      setLocationMessage("Current location updated from this device.");
    } catch {
      setLocationMessage("Location permission was not granted; the IP estimate remains in use.");
    } finally {
      setDeviceLocationLoading(false);
    }
  };

  const chooseDate = (date: string) => {
    setSelectedDate(date);
    setVisibleMonth(monthKeyFor(date));
  };

  const submitCustomLocation = (event: FormEvent) => {
    event.preventDefault();
    const latitude = Number(customLatitude);
    const longitude = Number(customLongitude);
    if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90 || !Number.isFinite(longitude) || longitude < -180 || longitude > 180) return;
    addLocation(makeLocation({ name: customName.trim() || `${latitude.toFixed(2)}°, ${longitude.toFixed(2)}°`, latitude, longitude, elevation: 0, bortle: 5 }));
    setCustomName("");
    setCustomLatitude("");
    setCustomLongitude("");
  };

  const metricsByDate = useMemo(() => new Map(monthlyMetrics.map((metric) => [metric.date, metric])), [monthlyMetrics]);
  const forecast = selectedMetrics && weatherEnabled ? applyCloudForecast(selectedMetrics, weather) : null;
  const nightScore = forecast?.nightScore ?? selectedMetrics?.nightScore ?? 0;
  const peakScore = forecast?.peakScore ?? selectedMetrics?.peakScore ?? 0;
  const today = dateKeyInTimeZone(new Date(), location.timezone);
  const [year, month] = visibleMonth.split("-").map(Number);
  const leadingDays = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();

  return (
    <main className="immersive-app">
      <div className="immersive-globe">
        <GlobePicker
          locations={savedLocations}
          activeLocationId={activeLocationId}
          onSelectLocation={selectLocation}
          onSelectCoordinates={(latitude, longitude) => addLocation(makeLocation({ name: `Pinned location (${latitude.toFixed(2)}°, ${longitude.toFixed(2)}°)`, latitude, longitude, elevation: 0, bortle: 5 }))}
        />
      </div>

      <header className="floating-header">
        <div className="wordmark"><span><Telescope size={19} /></span><div><strong>Galendar</strong><small>Milky Way planner</small></div></div>
        <div className={`connection ${offline ? "offline" : ""}`}><i /> {offline ? "Offline astronomy mode" : "Local sky calculations"}</div>
      </header>

      <aside className="floating-panel location-dock" aria-label="Locations">
        <div className="dock-heading">
          <span><MapPin size={15} /> Location list</span>
          <strong>{savedLocations.length} pinned</strong>
        </div>
        <p className="dock-copy">Search a place, paste coordinates, or right-click / long-press the globe, then confirm the pin. Every saved location is marked on the atlas.</p>
        <button className="current-location-action" type="button" onClick={updateDeviceLocation} disabled={deviceLocationLoading}><Crosshair size={14} /> {deviceLocationLoading ? "Locating…" : "Use device location"}</button>
        {locationMessage && <p className="location-message">{locationMessage}</p>}
        <PlaceSearch onSelect={(site) => addLocation(site)} />
        <section className="saved-locations" aria-label="Saved locations">
          {savedLocations.map((site) => <div className={`location-row ${site.id === activeLocationId ? "active" : ""}`} key={site.id}>
            <button className="location-choice" type="button" onClick={() => chooseLocation(site)}>
              <i /><span><strong>{site.name}</strong><small>{site.region || `${site.latitude.toFixed(2)}°, ${site.longitude.toFixed(2)}°`}</small></span>
              <em>B{site.bortle}</em>
            </button>
            <button className="remove-location" type="button" onClick={() => removeLocation(site.id)} disabled={site.id === currentLocationId || savedLocations.length === 1} aria-label={site.id === currentLocationId ? "Current location cannot be removed" : `Remove ${site.name}`} title={site.id === currentLocationId ? "Current location cannot be removed" : undefined}><Trash2 size={14} /></button>
          </div>)}
        </section>
        <details className="coordinate-entry">
          <summary><Plus size={15} /> Add coordinates</summary>
          <form onSubmit={submitCustomLocation}>
            <input value={customName} onChange={(event) => setCustomName(event.target.value)} placeholder="Location name (optional)" />
            <div><input type="number" required step="any" min="-90" max="90" value={customLatitude} onChange={(event) => setCustomLatitude(event.target.value)} placeholder="Latitude" /><input type="number" required step="any" min="-180" max="180" value={customLongitude} onChange={(event) => setCustomLongitude(event.target.value)} placeholder="Longitude" /></div>
            <button type="submit"><Plus size={14} /> Add to locations</button>
          </form>
        </details>
      </aside>

      <aside className="floating-panel plan-dock" aria-label="Night plan and calendar">
        <section className="night-panel">
          {nightLoading || !selectedMetrics ? <div className="night-loading"><i /> Calculating the night plan…</div> : <>
            <div className="night-heading"><div><p>{formatSiteDate(selectedMetrics.date, selectedMetrics.timezone)}</p><h1>Your night plan</h1></div><div className={`score-block ${scoreTone(nightScore)}`}><strong>{nightScore}</strong><span>{forecast?.hasForecast ? "with clouds" : "sky score"}</span></div></div>
            <p className="night-summary"><strong>{scoreLabel(nightScore)} conditions.</strong> Ratings require astronomical darkness, the Core above your horizon, and the Moon below it{forecast?.hasForecast ? ", then account for cloud cover" : ""}.</p>
            <div className="window-callout"><Timer size={19} /><div><span>Best observing window</span>{selectedMetrics.bestWindow ? <strong>{formatSiteTime(selectedMetrics.bestWindow.start, selectedMetrics.timezone)} – {formatSiteTime(selectedMetrics.bestWindow.end, selectedMetrics.timezone)}</strong> : <strong>No usable window</strong>}<small>{selectedMetrics.bestWindow ? `${selectedMetrics.bestWindow.durationMinutes} moonless minutes after astronomical twilight` : "Try another date, site, or horizon setting."}</small></div><b>Peak {peakScore}</b></div>
            <div className="metrics-grid"><Metric icon={<Sun size={16} />} label="Sunset / sunrise" value={`${formatSiteTime(selectedMetrics.sunset, selectedMetrics.timezone)} – ${formatSiteTime(selectedMetrics.sunrise, selectedMetrics.timezone)}`} /><Metric icon={<Sun size={16} />} label="Astronomical dark" value={`${formatSiteTime(selectedMetrics.astronomicalDusk, selectedMetrics.timezone)} – ${formatSiteTime(selectedMetrics.astronomicalDawn, selectedMetrics.timezone)}`} /><Metric icon={<Moon size={16} />} label="Moonset / moonrise" value={`${formatSiteTime(selectedMetrics.moonSet, selectedMetrics.timezone)} – ${formatSiteTime(selectedMetrics.moonRise, selectedMetrics.timezone)}`} /><Metric icon={<Moon size={16} />} label="Moon phase" value={`${Math.round(selectedMetrics.moonPhasePct * 100)}% · ${selectedMetrics.moonPhaseName}`} /><Metric icon={<Compass size={16} />} label={`Core above ${settings.horizonThreshold}°`} value={`${formatSiteTime(selectedMetrics.coreRise, selectedMetrics.timezone)} – ${formatSiteTime(selectedMetrics.coreSet, selectedMetrics.timezone)}`} /><Metric icon={<Timer size={16} />} label="Moonless time" value={selectedMetrics.observableMinutes ? `${selectedMetrics.observableMinutes} minutes` : "None"} /></div>
            <section className="best-times-panel"><div><p>Best moments</p><span>Core altitude · compass direction</span></div><BestTimes samples={forecast?.timeline ?? selectedMetrics.timeline} timezone={selectedMetrics.timezone} /></section>
          </>}
        </section>

        <section className="planning-controls" aria-label="Planner controls">
          <label><span><CalendarDays size={14} /> Selected date</span><input type="date" value={selectedDate} onChange={(event) => chooseDate(event.target.value)} /></label>
          <label className="weather-control"><span><Cloud size={14} /> Cloud forecast</span><button type="button" className={weatherEnabled ? "switch on" : "switch"} disabled={offline} onClick={() => setWeatherEnabled((enabled) => !enabled)} aria-pressed={weatherEnabled}><i /> {weatherEnabled ? "On" : "Off"}</button></label>
          <details className="settings-control"><summary><Settings2 size={14} /> Tune the plan</summary><div><label>Horizon <output>{settings.horizonThreshold}°</output><input type="range" min="0" max="35" value={settings.horizonThreshold} onChange={(event) => setSettings((current) => ({ ...current, horizonThreshold: Number(event.target.value) }))} /></label><label>Bortle <output>{settings.bortleScale}</output><input type="range" min="1" max="9" value={settings.bortleScale} onChange={(event) => setSettings((current) => ({ ...current, bortleScale: Number(event.target.value) }))} /></label></div></details>
          {weatherMessage && <p className="planner-message">{weatherMessage}</p>}
        </section>

        <section className="calendar-panel">
          <div className="calendar-toolbar"><div><p>Choose a night</p><h2>{formatMonth(visibleMonth, location.timezone)}</h2></div><div><button onClick={() => setVisibleMonth((current) => shiftMonth(current, -1))} aria-label="Previous month"><ChevronLeft size={17} /></button><button onClick={() => chooseDate(today)}>Today</button><button onClick={() => setVisibleMonth((current) => shiftMonth(current, 1))} aria-label="Next month"><ChevronRight size={17} /></button></div></div>
          <div className="score-key"><span><i className="excellent" /> Excellent</span><span><i className="good" /> Good</span><span><i className="limited" /> Limited</span>{weatherEnabled && <span><Cloud size={13} /> Forecast where available</span>}</div>
          <div className="weekday-row">{["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((day) => <span key={day}>{day}</span>)}</div>
          <div className="date-grid">{Array.from({ length: leadingDays }).map((_, index) => <span key={`empty-${index}`} />)}{monthDates(visibleMonth).map((date) => {
            const metric = metricsByDate.get(date);
            const adjusted = metric && weatherEnabled ? applyCloudForecast(metric, weather) : null;
            const score = adjusted?.nightScore ?? metric?.nightScore ?? 0;
            return <button key={date} onClick={() => chooseDate(date)} className={`date-cell ${scoreTone(score)} ${selectedDate === date ? "selected" : ""}`}><span>{Number(date.slice(-2))}</span>{metric ? <strong>{score}</strong> : <i />}{adjusted?.hasForecast && <Cloud size={11} />}</button>;
          })}</div>
          {calendarLoading && <div className="loading-line"><i /> Calculating this month for {location.timezone}…</div>}
        </section>
      </aside>
      <div className="globe-reticle" aria-hidden="true"><Crosshair size={17} /></div>
    </main>
  );
}
