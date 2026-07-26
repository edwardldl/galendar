# Galendar design wiki

This document captures the intended product and implementation design for future Codex sessions. Keep it current when changing interaction rules, globe rendering, or visual hierarchy.

## Product intent

Galendar is a PWA for planning Galactic Core observing and photography. The globe is the primary interface; the location list and observing calendar are supporting panels.

The product should feel like a calm night-sky instrument:

- dark, opaque, monochrome Earth;
- restrained blue interactive controls, with warm gold for the selected location and Sun-related controls;
- no dashboard-style page chrome around the globe;
- precise astronomy information without claiming to guarantee observable conditions.

## Screen structure

`src/app/page.tsx` owns application state and composes the interface.

```text
immersive-app
├── immersive-globe
│   └── GlobePicker (full-viewport WebGL globe)
├── floating header (brand + connection state)
├── location dock (left on desktop, below globe on mobile)
└── plan dock (right on desktop, below location dock on mobile)
```

`src/app/globals.css` owns the entire visual system. It is intentionally code-native CSS rather than a component library theme. Desktop uses overlaid translucent panels; below 760px the layout becomes a single vertical document with the globe first.

## Globe design and layers

`src/components/GlobePicker.tsx` owns all WebGL and globe interactions. Keep the globe mounted once—do not remount it when locations change. Location changes should use `pointOfView(..., 1100)` for a smooth fly-to.

Layer order and intent:

1. Opaque charcoal ocean (`MeshPhongMaterial`) and opaque gray land caps/sides.
2. GPU light-pollution points from `src/data/light_pollution_points.json`.
3. HTML location markers and collision-managed callout labels.
4. World-space stars, Sun, and Moon.

The continent and ocean materials must remain opaque. Stars and celestial sprites use depth testing so they cannot appear through the globe.

### Location tags

Location markers are HTML elements provided through `globe.gl`'s `htmlElementsData` API. Their visual language is fixed:

- small blue dot with a thin white rim for ordinary tags;
- warm gold dot for a toggled/selected tag;
- short, consistent 24–30px connector line;
- compact dark callout label;
- collision placement picks from short candidate offsets and avoids overlap.

The provisional `Pinned location` tag uses the exact same marker, connector, and collision logic. Do not replace it with a Three.js point or a separate visual style.

### Globe interaction contract

Avoid accidental location creation.

| Input | Result |
| --- | --- |
| Drag / scroll | Rotate / zoom the globe. |
| Right-click on desktop | Opens a provisional `Pinned location` tag and confirmation action. |
| Long-press on touch | Same as right-click. |
| Click **Pin location** | Saves the location and flies to it. |
| Click provisional tag/dot or cancel button | Cancels the pending pin and resumes auto-rotation. |
| Click a saved tag | Toggles that tag, selects its location, and pauses auto-rotation. |
| Click land or ocean away from a tag | Clears the tag toggle and resumes auto-rotation. |

Right-click uses a direct `contextmenu` coordinate lookup, not `globe.gl` hover callbacks. This is deliberate: polygons intercept the library's right-click callback and made one-click pin selection unreliable.

The globe auto-rotates only on fine-pointer devices and only when there is no selected/hovered tag or pending pin. Its speed scales down as the camera gets closer.

## Light pollution

The dataset is a static module import, not a runtime network request:

`src/data/light_pollution_points.json`

It contains VIIRS points and is rendered as GPU `THREE.Points`, never as tens of thousands of DOM elements. Two precomputed point layers are swapped for reliable daylight rendering:

- default: all points visible;
- **Hide sunlit dots** enabled: brightness transitions smoothly from full night through dawn/dusk, then turns off above roughly +9° solar altitude.

The setting is off by default. Keep it off by default unless product direction changes.

## Celestial background

Stars, Sun, and Moon are handled in `createCelestialBackdrop` in `GlobePicker.tsx`.

- Stars are deterministic world-space points.
- Sun is a procedural canvas sprite placed from its live geocentric direction.
- Moon uses `astronomy-engine` for live geocentric position and `MoonPhase` for its phase.

Moon placement takes its geocentric EQJ vector, rotates it to the equator of date, converts it to a sublunar latitude/longitude using Greenwich sidereal time, and places it relative to the globe. Its displayed orbit is intentionally compressed to approximately 18–21 Earth radii for legibility; its direction, lunar distance variation, and phase remain astronomy-derived. The same live solar direction drives the Sun sprite, globe key light, and day-side light-pollution fade.

The moon canvas is redrawn from the current phase, with correct waxing/waning side. Celestial positions and the sunlight mask refresh every minute.

## Location model

`PlannerLocation` is defined in `src/lib/types.ts`; `GlobeLocation` adds an `id`.

Default saved locations are:

- Current location (protected; cannot be deleted)
- Mauna Kea
- Aoraki / Mount Cook

On launch, `src/lib/locationService.ts` requests a coarse IP location first without prompting for device permission. It is saved as `current-location`, placed first in the list, and made active. The **Use device location** button in the location dock makes the browser geolocation request only after the user chooses it; a successful result updates the same protected entry. If permission is denied, keep the IP estimate.

Locations persist in `localStorage`. Deprecated historical presets are filtered when restoring saved data. A coordinate duplicate should update/select the existing location rather than creating another row.

## Astronomy and scoring

`src/lib/astroEngine.ts` uses `astronomy-engine` locally. A usable observing sample requires:

1. astronomical darkness (Sun at or below −18°),
2. Moon below the horizon, and
3. Galactic Core above the configured horizon.

The score combines Core altitude, Bortle class, Moon illumination/altitude/separation, and optional cloud cover. Display both sunset/sunrise and moonset/moonrise in the information panel. The best observing window must mean moonless time after astronomical twilight, not merely a high score.

Predictions are cached in IndexedDB through `src/lib/db.ts`. When changing prediction semantics, bump the cache key version.

## External services and offline behavior

- Place search: Open-Meteo geocoding (`src/lib/geocoding.ts`).
- Cloud forecast: Open-Meteo (`src/lib/weatherService.ts`).
- Approximate startup location: `ipwho.is` (`fetchIpLocation`).
- Exact current location: browser `navigator.geolocation`, only after the explicit button press.

Astronomy calculations and cached app shell work offline. Search, cloud forecasts, IP location, and a first-time device location request require connectivity or browser permission as applicable.

## PWA and mobile requirements

The app remains a PWA. Preserve `public/manifest.json`, service worker registration, and `public/sw.js` when changing assets.

On mobile:

- globe comes first and keeps a useful minimum height;
- panels are no longer fixed overlays;
- touch uses long-press + confirmation for pinning;
- interactive controls have 42px minimum targets;
- no critical action should require hover or a right mouse button.

## Change checklist

Before handing off a UI or interaction change:

1. Do not remount the globe for a location update.
2. Preserve opaque globe materials and depth-tested celestial objects.
3. Check desktop and the `max-width: 760px` layout rules.
4. Keep Current location protected and IP-first / device-button-second.
5. Run:

   ```bash
   npm run lint
   npm run build
   git diff --check
   ```
