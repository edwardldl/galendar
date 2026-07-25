# Galendar

A progressive web app for planning Milky Way Galactic Core observation and photography sessions.

For the interaction model, globe layer design, and continuation notes, see the [design wiki](docs/DESIGN_WIKI.md).

## Prediction model

Galendar calculates the selected observing date in the timezone of the selected coordinates. It uses `astronomy-engine` locally for Sun, Moon, and Galactic Core geometry, including solved sunrise/sunset, astronomical twilight, and horizon-crossing events.

A night receives an astronomy score only when both conditions are true:

- the Sun is at least 18° below the horizon; and
- the Galactic Core is above the configured local horizon.

The score combines:

- Galactic Core altitude;
- the selected Bortle light-pollution class;
- Moon illumination and altitude; and
- Moon–Core angular separation.

The optional cloud layer requests hourly Open-Meteo cloud cover in the observing site’s own timezone and applies it only where a forecast exists. It never treats unavailable forecast data as clear sky.

This is an astronomical planning tool, not an observation guarantee. Terrain, smoke, haze, transparency, local lights, and weather can still materially change conditions.

## Run locally

```bash
npm install
npm run dev
```

Then open `http://localhost:3000`.

## Offline/PWA behavior

The service worker caches the application shell and static assets. Astronomical predictions run entirely in the browser and work offline after the app has been visited once. IP location, GPS permission, and cloud forecasts naturally require connectivity.

## Choosing a location

Galendar supports three ways to set an observing site:

- Search by name using Open-Meteo's GeoNames-backed place index. Search results include coordinates, elevation, and timezone.
- Paste exact latitude and longitude for trailheads, campsites, or other remote sites.
- Drag, zoom, and click the interactive [`three-globe`](https://github.com/vasturiano/three-globe) globe to drop a coordinate marker. If WebGL is unavailable, place search and coordinate entry remain usable.
