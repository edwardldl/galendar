import * as Astronomy from "astronomy-engine";
import { addDays, zonedDateTimeToUtc } from "./time";
import { PlannerLocation, PlannerSettings } from "./types";

const GALACTIC_CORE = Astronomy.Body.Star1;
const CORE_RA_HOURS = 17.7611222;
const CORE_DEC_DEGREES = -29.007806;

// Astronomy Engine lets a fixed target use its precise rise/set and altitude solvers.
Astronomy.DefineStar(GALACTIC_CORE, CORE_RA_HOURS, CORE_DEC_DEGREES, 26_000);

export interface SkySample {
  time: Date;
  sunAltitude: number;
  moonAltitude: number;
  moonAzimuth: number;
  moonIllumination: number;
  coreAltitude: number;
  coreAzimuth: number;
  moonCoreSeparation: number;
  score: number;
  isAstronomicalDark: boolean;
  isMoonless: boolean;
  isObservable: boolean;
}

export interface ObservingWindow {
  start: Date;
  end: Date;
  durationMinutes: number;
  averageScore: number;
  peakScore: number;
}

export interface DailyAstroMetrics {
  date: string;
  timezone: string;
  sunrise: Date | null;
  sunset: Date | null;
  astronomicalDusk: Date | null;
  astronomicalDawn: Date | null;
  moonRise: Date | null;
  moonSet: Date | null;
  coreRise: Date | null;
  coreSet: Date | null;
  moonPhasePct: number;
  moonPhaseName: string;
  nightScore: number;
  peakScore: number;
  observableMinutes: number;
  bestWindow: ObservingWindow | null;
  timeline: SkySample[];
}

const BORTLE_FACTORS = [0, 1, 0.96, 0.88, 0.76, 0.62, 0.47, 0.31, 0.18, 0.09];
const SAMPLE_MINUTES = 5;

const clamp = (value: number, min = 0, max = 1) => Math.min(max, Math.max(min, value));
const degToRad = (degrees: number) => (degrees * Math.PI) / 180;

const angularSeparation = (
  first: { ra: number; dec: number },
  second: { ra: number; dec: number }
) => {
  const firstDec = degToRad(first.dec);
  const secondDec = degToRad(second.dec);
  const raDifference = degToRad((first.ra - second.ra) * 15);
  const cosine =
    Math.sin(firstDec) * Math.sin(secondDec) +
    Math.cos(firstDec) * Math.cos(secondDec) * Math.cos(raDifference);
  return Math.acos(clamp(cosine, -1, 1)) * (180 / Math.PI);
};

const moonPhaseName = (phase: number, illumination: number) => {
  if (illumination < 0.02) return "New Moon";
  if (illumination > 0.98) return "Full Moon";
  if (phase < 90) return phase > 80 ? "First Quarter" : "Waxing Crescent";
  if (phase < 180) return "Waxing Gibbous";
  if (phase < 270) return phase > 260 ? "Last Quarter" : "Waning Gibbous";
  return "Waning Crescent";
};

const sampleSky = (date: Date, location: PlannerLocation, settings: PlannerSettings): SkySample => {
  const observer = new Astronomy.Observer(location.latitude, location.longitude, location.elevation);
  const time = Astronomy.MakeTime(date);
  const sun = Astronomy.Equator(Astronomy.Body.Sun, time, observer, true, true);
  const moon = Astronomy.Equator(Astronomy.Body.Moon, time, observer, true, true);
  const core = Astronomy.Equator(GALACTIC_CORE, time, observer, true, true);
  const sunHorizontal = Astronomy.Horizon(time, observer, sun.ra, sun.dec, "normal");
  const moonHorizontal = Astronomy.Horizon(time, observer, moon.ra, moon.dec, "normal");
  const coreHorizontal = Astronomy.Horizon(time, observer, core.ra, core.dec, "normal");
  const illumination = Astronomy.Illumination(Astronomy.Body.Moon, time).phase_fraction;
  const separation = angularSeparation(moon, core);
  const isAstronomicalDark = sunHorizontal.altitude <= -18;
  // A usable Milky Way exposure window needs both astronomical darkness and
  // the Moon below the horizon; lunar phase is not a substitute for moonset.
  const isMoonless = moonHorizontal.altitude < 0;
  const isObservable = isAstronomicalDark && isMoonless && coreHorizontal.altitude >= settings.horizonThreshold;

  let score = 0;
  if (isObservable) {
    const thresholdSin = Math.sin(degToRad(settings.horizonThreshold));
    const coreSin = Math.sin(degToRad(coreHorizontal.altitude));
    const altitudeFactor = 0.42 + 0.58 * Math.pow(clamp((coreSin - thresholdSin) / (Math.sin(degToRad(70)) - thresholdSin)), 0.55);
    const moonHeight = clamp(Math.sin(degToRad(moonHorizontal.altitude)));
    const proximity = Math.exp(-Math.pow(separation / 42, 2));
    const moonPenalty = clamp(illumination * moonHeight * (0.28 + 0.72 * proximity));
    const lightPollutionFactor = BORTLE_FACTORS[clamp(Math.round(settings.bortleScale), 1, 9)];
    score = Math.round(100 * lightPollutionFactor * altitudeFactor * (1 - moonPenalty));
  }

  return {
    time: date,
    sunAltitude: sunHorizontal.altitude,
    moonAltitude: moonHorizontal.altitude,
    moonAzimuth: moonHorizontal.azimuth,
    moonIllumination: illumination,
    coreAltitude: coreHorizontal.altitude,
    coreAzimuth: coreHorizontal.azimuth,
    moonCoreSeparation: separation,
    score,
    isAstronomicalDark,
    isMoonless,
    isObservable,
  };
};

export const scoreTimeline = (timeline: SkySample[]) => {
  const observable = timeline.filter((sample) => sample.isObservable);
  const observableMinutes = observable.length * SAMPLE_MINUTES;
  if (!observable.length) {
    return { nightScore: 0, peakScore: 0, observableMinutes: 0 };
  }

  // A night's rating is the best two hours, discounted when the usable window is short.
  const topTwoHours = [...observable]
    .sort((left, right) => right.score - left.score)
    .slice(0, Math.ceil(120 / SAMPLE_MINUTES));
  const average = topTwoHours.reduce((sum, sample) => sum + sample.score, 0) / topTwoHours.length;
  const durationFactor = clamp(observableMinutes / 90);

  return {
    nightScore: Math.round(average * durationFactor),
    peakScore: Math.max(...observable.map((sample) => sample.score)),
    observableMinutes,
  };
};

const findBestWindow = (timeline: SkySample[]): ObservingWindow | null => {
  const windows: ObservingWindow[] = [];
  let segment: SkySample[] = [];

  const closeSegment = () => {
    if (!segment.length) return;
    const scores = segment.map((sample) => sample.score);
    const durationMinutes = segment.length * SAMPLE_MINUTES;
    windows.push({
      start: segment[0].time,
      end: new Date(segment[segment.length - 1].time.getTime() + SAMPLE_MINUTES * 60_000),
      durationMinutes,
      averageScore: Math.round(scores.reduce((sum, score) => sum + score, 0) / scores.length),
      peakScore: Math.max(...scores),
    });
    segment = [];
  };

  timeline.forEach((sample) => {
    if (sample.isObservable) segment.push(sample);
    else closeSegment();
  });
  closeSegment();

  return windows.sort(
    (left, right) =>
      right.averageScore * Math.min(1, right.durationMinutes / 75) -
      left.averageScore * Math.min(1, left.durationMinutes / 75)
  )[0] ?? null;
};

const eventDate = (time: Astronomy.AstroTime | null) => time?.date ?? null;

/**
 * Calculates the observing night in the selected site's own civil timezone.
 * Sun and Moon events are solved by Astronomy Engine; the fixed Galactic Core is
 * also registered as a star so its horizon crossings are solved rather than guessed.
 */
export const calculateDailyMetrics = (
  date: string,
  location: PlannerLocation,
  settings: PlannerSettings
): DailyAstroMetrics => {
  const observer = new Astronomy.Observer(location.latitude, location.longitude, location.elevation);
  const dayStart = zonedDateTimeToUtc(date, location.timezone);
  const nextDate = addDays(date, 1);
  const localNoon = zonedDateTimeToUtc(date, location.timezone, 12);
  const timelineStart = zonedDateTimeToUtc(date, location.timezone, 15);
  const timelineEnd = zonedDateTimeToUtc(nextDate, location.timezone, 11);

  const sunset = eventDate(Astronomy.SearchRiseSet(Astronomy.Body.Sun, observer, -1, dayStart, 1.1));
  // The plan is for the night that starts on `date`: sunset first, then the
  // following sunrise. Moon events use the same afternoon-to-morning span.
  const sunrise = eventDate(Astronomy.SearchRiseSet(Astronomy.Body.Sun, observer, 1, sunset ?? timelineStart, 1.1));
  const astronomicalDusk = eventDate(Astronomy.SearchAltitude(Astronomy.Body.Sun, observer, -1, dayStart, 1.1, -18));
  const astronomicalDawn = eventDate(
    Astronomy.SearchAltitude(Astronomy.Body.Sun, observer, 1, astronomicalDusk ?? dayStart, 1.1, -18)
  );
  const moonRise = eventDate(Astronomy.SearchRiseSet(Astronomy.Body.Moon, observer, 1, timelineStart, 1.1));
  const moonSet = eventDate(Astronomy.SearchRiseSet(Astronomy.Body.Moon, observer, -1, timelineStart, 1.1));
  const coreRise = eventDate(Astronomy.SearchAltitude(GALACTIC_CORE, observer, 1, localNoon, 1.1, settings.horizonThreshold));
  const coreSet = eventDate(Astronomy.SearchAltitude(GALACTIC_CORE, observer, -1, localNoon, 1.1, settings.horizonThreshold));

  const timeline: SkySample[] = [];
  for (let time = timelineStart.getTime(); time <= timelineEnd.getTime(); time += SAMPLE_MINUTES * 60_000) {
    timeline.push(sampleSky(new Date(time), location, settings));
  }

  const midnight = zonedDateTimeToUtc(nextDate, location.timezone);
  const moon = Astronomy.Illumination(Astronomy.Body.Moon, midnight).phase_fraction;
  const phase = Astronomy.MoonPhase(midnight);
  const summary = scoreTimeline(timeline);

  return {
    date,
    timezone: location.timezone,
    sunrise,
    sunset,
    astronomicalDusk,
    astronomicalDawn,
    moonRise,
    moonSet,
    coreRise,
    coreSet,
    moonPhasePct: moon,
    moonPhaseName: moonPhaseName(phase, moon),
    ...summary,
    bestWindow: findBestWindow(timeline),
    timeline,
  };
};
