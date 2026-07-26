"use client";

import * as Astronomy from "astronomy-engine";
import Globe, { type GlobeInstance } from "globe.gl";
import { Crosshair, MapPin, Rotate3D, Sun, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { feature } from "topojson-client";
import { AdditiveBlending, AmbientLight, BufferGeometry, CanvasTexture, Color, DirectionalLight, DoubleSide, Float32BufferAttribute, Group, MeshBasicMaterial, MeshPhongMaterial, Points, PointsMaterial, Sprite, SpriteMaterial, Vector3 } from "three";
import landTopology from "world-atlas/land-110m.json";
import lightPollutionSource from "../data/light_pollution_points.json";
import { PlannerLocation } from "../lib/types";

export interface GlobeLocation extends PlannerLocation {
  id: string;
}

interface GlobePickerProps {
  locations: GlobeLocation[];
  activeLocationId: string;
  onSelectCoordinates: (latitude: number, longitude: number) => void;
  onSelectLocation: (id: string) => void;
}

interface GlobeMarker extends GlobeLocation {
  lat: number;
  lng: number;
}

interface LabelOffset {
  x: number;
  y: number;
}

interface PendingPin {
  latitude: number;
  longitude: number;
  trigger: "Right-click" | "Long press";
}

const topology = landTopology as unknown as { objects: { land: never } };
const land = feature(topology as never, topology.objects.land);
const continents = (land as unknown as { features?: object[] }).features ?? [land];
const lightPollutionPoints = (lightPollutionSource as unknown as { data: Array<[number, number, number]> }).data;
const astronomicalTwilightSine = Math.sin((-18 * Math.PI) / 180);
const daylightFadeEndSine = Math.sin((9 * Math.PI) / 180);
const pendingPinMarkerId = "__pending-location-pin__";
const earthRadiusAu = 6_378.137 / 149_597_870.7;
const displayedMoonDistanceScale = 0.32;

const wrapLongitude = (longitude: number) => ((longitude + 180) % 360 + 360) % 360 - 180;

const vectorToSubpoint = (vectorEqj: Astronomy.Vector, time: Astronomy.AstroTime) => {
  const vector = Astronomy.RotateVector(Astronomy.Rotation_EQJ_EQD(time), vectorEqj);
  const distanceAu = Math.hypot(vector.x, vector.y, vector.z);
  const latitude = Math.asin(vector.z / distanceAu) * (180 / Math.PI);
  const rightAscensionHours = ((Math.atan2(vector.y, vector.x) * 12) / Math.PI + 24) % 24;
  return {
    latitude,
    longitude: wrapLongitude((rightAscensionHours - Astronomy.SiderealTime(time)) * 15),
    distanceAu,
  };
};

const drawMoonPhase = (context: CanvasRenderingContext2D, phaseDegrees: number) => {
  const canvasSize = context.canvas.width;
  const center = canvasSize / 2;
  const radius = canvasSize * 0.39;
  const data = context.createImageData(canvasSize, canvasSize);
  const phaseRadians = phaseDegrees * (Math.PI / 180);
  // The phase angle is 0° at new Moon and 180° at full Moon. This light
  // vector produces the correct waxing (right-lit) and waning (left-lit) face.
  const sunX = Math.sin(phaseRadians);
  const sunZ = -Math.cos(phaseRadians);
  const craters = [[-0.35, -0.2, 0.1], [0.25, -0.36, 0.07], [0.31, 0.23, 0.12], [-0.14, 0.36, 0.06], [0.04, 0.03, 0.045]];

  for (let pixelY = 0; pixelY < canvasSize; pixelY += 1) {
    for (let pixelX = 0; pixelX < canvasSize; pixelX += 1) {
      const normalizedX = (pixelX + 0.5 - center) / radius;
      const normalizedY = (pixelY + 0.5 - center) / radius;
      const radialSquared = normalizedX * normalizedX + normalizedY * normalizedY;
      if (radialSquared > 1) continue;
      const normalizedZ = Math.sqrt(1 - radialSquared);
      const sunlight = Math.max(0, normalizedX * sunX + normalizedZ * sunZ);
      const texture = 0.91 + 0.05 * Math.sin(normalizedX * 29 + normalizedY * 17) + 0.035 * Math.sin(normalizedX * 61 - normalizedY * 37);
      const craterShade = craters.reduce((shade, [x, y, craterRadius]) => {
        const distanceSquared = (normalizedX - x) ** 2 + (normalizedY - y) ** 2;
        return shade - 0.2 * Math.exp(-distanceSquared / (craterRadius * craterRadius));
      }, 1);
      const brightness = (sunlight > 0 ? 0.28 + sunlight * 0.72 : 0.035) * texture * craterShade;
      const edge = Math.min(1, (1 - Math.sqrt(radialSquared)) * 36);
      const offset = (pixelY * canvasSize + pixelX) * 4;
      data.data[offset] = Math.round(238 * brightness);
      data.data[offset + 1] = Math.round(236 * brightness);
      data.data[offset + 2] = Math.round(222 * brightness);
      data.data[offset + 3] = Math.round(255 * edge);
    }
  }
  context.putImageData(data, 0, 0);
};

const labelCandidates: LabelOffset[] = [
  { x: 0, y: -29 }, { x: 27, y: -22 }, { x: 35, y: -5 }, { x: 32, y: 17 },
  { x: 14, y: 29 }, { x: -14, y: 29 }, { x: -32, y: 17 }, { x: -35, y: -5 },
  { x: -27, y: -22 }, { x: 0, y: 38 }, { x: 44, y: -31 }, { x: -44, y: -31 },
  { x: 49, y: 23 }, { x: -49, y: 23 },
];

const labelStyle = "position:absolute;display:block;margin:0;border:0;border-radius:4px;background:rgba(4,10,19,.76);color:#f7fbff;padding:4px 6px;font:600 10px/1.1 var(--font-inter,Arial,sans-serif);letter-spacing:.035em;text-align:left;white-space:nowrap;cursor:pointer;box-shadow:0 3px 12px rgba(0,0,0,.2);transition:opacity 140ms ease,background-color 140ms ease,box-shadow 140ms ease;";

const styleMarkerCore = (core: HTMLElement, active: boolean) => {
  core.style.width = `${active ? 9 : 7}px`;
  core.style.height = `${active ? 9 : 7}px`;
  core.style.background = active ? "#ffe29a" : "#67b7fa";
  core.style.boxShadow = active
    ? "0 0 0 4px rgba(255,211,126,.22),0 0 16px rgba(255,220,142,.78)"
    : "0 0 0 4px rgba(94,178,245,.18),0 0 16px rgba(126,197,255,.64)";
};

const toMarkers = (locations: GlobeLocation[], pendingPin?: PendingPin | null): GlobeMarker[] => [
  ...locations.map((location) => ({
    ...location,
    lat: location.latitude,
    lng: location.longitude,
  })),
  ...(pendingPin ? [{
    id: pendingPinMarkerId,
    name: "Pinned location",
    latitude: pendingPin.latitude,
    longitude: pendingPin.longitude,
    elevation: 0,
    bortle: 5,
    timezone: "UTC",
    lat: pendingPin.latitude,
    lng: pendingPin.longitude,
  }] : []),
];

const createLightPollutionLayer = (globe: GlobeInstance, sunlightDirection: Vector3) => {
  const positions = new Float32Array(lightPollutionPoints.length * 3);
  const fullColors = new Float32Array(lightPollutionPoints.length * 3);
  const nightColors = new Float32Array(lightPollutionPoints.length * 3);

  lightPollutionPoints.forEach(([latitude, longitude, intensity], index) => {
    const position = globe.getCoords(latitude, longitude, 0.011);
    const brightness = Math.pow(intensity, 0.58);
    const offset = index * 3;
    positions[offset] = position.x;
    positions[offset + 1] = position.y;
    positions[offset + 2] = position.z;
    // Warm light remains legible on the monochrome land without overwhelming it.
    fullColors[offset] = brightness;
    fullColors[offset + 1] = brightness * 0.55;
    fullColors[offset + 2] = brightness * 0.16;
  });

  // The full-night layer stays static. The daylight-masked layer is refreshed
  // from the live solar direction without rebuilding the globe itself.
  const createLayer = (colors: Float32Array, name: string) => {
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new Float32BufferAttribute(positions.slice(), 3));
    geometry.setAttribute("color", new Float32BufferAttribute(colors, 3));
    const material = new PointsMaterial({
      size: 1.05,
      vertexColors: true,
      transparent: true,
      opacity: 0.82,
      depthWrite: false,
      blending: AdditiveBlending,
      sizeAttenuation: true,
    });
    const layer = new Points(geometry, material);
    layer.name = name;
    layer.renderOrder = 2;
    // The visual layer must never steal globe clicks used to create locations.
    layer.raycast = () => undefined;
    globe.scene().add(layer);
    return { layer, geometry, material };
  };
  const fullLayer = createLayer(fullColors, "VIIRS 2021 light pollution");
  const nightLayer = createLayer(nightColors, "VIIRS 2021 light pollution — sunrise masked");
  nightLayer.layer.visible = false;
  // Keep the initially hidden layer transparent as well as invisible. Otherwise
  // its first frame during the initial cross-fade briefly doubles night-side dots.
  nightLayer.material.opacity = 0;
  let daylightMaskEnabled = false;
  let maskTransitionFrame: number | null = null;

  const setSunlightDirection = (direction: Vector3) => {
    const sunlight = direction.clone().normalize();
    for (let index = 0; index < lightPollutionPoints.length; index += 1) {
      const offset = index * 3;
      const distance = Math.hypot(positions[offset], positions[offset + 1], positions[offset + 2]);
      const sunExposure = (positions[offset] * sunlight.x + positions[offset + 1] * sunlight.y + positions[offset + 2] * sunlight.z) / distance;
      // Fade across astronomical/civil twilight, then remove lights in broad
      // daylight. The direction changes continuously with the real Sun.
      const transition = Math.max(0, Math.min(1, (sunExposure - astronomicalTwilightSine) / (daylightFadeEndSine - astronomicalTwilightSine)));
      const easedTransition = transition * transition * (3 - 2 * transition);
      const nightBrightness = fullColors[offset] * (1 - easedTransition);
      nightColors[offset] = nightBrightness;
      nightColors[offset + 1] = nightBrightness * 0.55;
      nightColors[offset + 2] = nightBrightness * 0.16;
    }
    // Replacing the GPU attribute forces an immediate redraw across WebGL
    // implementations; it avoids the deferred-update issue seen with in-place
    // color mutation on this large point cloud.
    const previousColor = nightLayer.geometry.getAttribute("color");
    nightLayer.geometry.setAttribute("color", new Float32BufferAttribute(nightColors.slice(), 3));
    if ("dispose" in previousColor && typeof previousColor.dispose === "function") previousColor.dispose();
  };
  setSunlightDirection(sunlightDirection);

  const setDaylightMask = (enabled: boolean) => {
    if (enabled === daylightMaskEnabled && maskTransitionFrame === null) return;
    if (maskTransitionFrame !== null) window.cancelAnimationFrame(maskTransitionFrame);
    const fullStart = fullLayer.layer.visible ? fullLayer.material.opacity : 0;
    const nightStart = nightLayer.layer.visible ? nightLayer.material.opacity : 0;
    const fullEnd = enabled ? 0 : 0.82;
    const nightEnd = enabled ? 0.82 : 0;
    const startedAt = performance.now();
    daylightMaskEnabled = enabled;
    fullLayer.layer.visible = true;
    nightLayer.layer.visible = true;

    const animate = (now: number) => {
      const progress = Math.min(1, (now - startedAt) / 380);
      const eased = progress * progress * (3 - 2 * progress);
      fullLayer.material.opacity = fullStart + (fullEnd - fullStart) * eased;
      nightLayer.material.opacity = nightStart + (nightEnd - nightStart) * eased;
      if (progress < 1) {
        maskTransitionFrame = window.requestAnimationFrame(animate);
        return;
      }
      fullLayer.layer.visible = !enabled;
      nightLayer.layer.visible = enabled;
      maskTransitionFrame = null;
    };
    maskTransitionFrame = window.requestAnimationFrame(animate);
  };

  return {
    setDaylightMask,
    setSunlightDirection,
    dispose: () => {
      if (maskTransitionFrame !== null) window.cancelAnimationFrame(maskTransitionFrame);
      [fullLayer, nightLayer].forEach(({ layer, geometry, material }) => {
        globe.scene().remove(layer);
        geometry.dispose();
        material.dispose();
      });
    },
  };
};

const createCelestialBackdrop = (globe: GlobeInstance, onSunDirectionChange: (direction: Vector3) => void) => {
  const scene = globe.scene();
  const backdrop = new Group();
  const starsGeometry = new BufferGeometry();
  const starPositions = new Float32Array(1200 * 3);
  let seed = 0x51a7;
  const random = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0x1_0000_0000;
  };

  for (let index = 0; index < starPositions.length; index += 3) {
    const vertical = random() * 2 - 1;
    const azimuth = random() * Math.PI * 2;
    const radius = 720 + random() * 140;
    const horizontal = Math.sqrt(1 - vertical * vertical);
    starPositions[index] = radius * horizontal * Math.cos(azimuth);
    starPositions[index + 1] = radius * vertical;
    starPositions[index + 2] = radius * horizontal * Math.sin(azimuth);
  }
  starsGeometry.setAttribute("position", new Float32BufferAttribute(starPositions, 3));
  const starsMaterial = new PointsMaterial({
    color: 0xf2eee4,
    size: 1.25,
    sizeAttenuation: false,
    transparent: true,
    opacity: 0.7,
    depthTest: true,
    depthWrite: false,
  });
  const stars = new Points(starsGeometry, starsMaterial);
  stars.renderOrder = -12;
  stars.raycast = () => undefined;

  const sunCanvas = document.createElement("canvas");
  sunCanvas.width = sunCanvas.height = 256;
  const sunContext = sunCanvas.getContext("2d");
  if (!sunContext) throw new Error("Unable to create the solar texture");
  const sunGradient = sunContext.createRadialGradient(128, 128, 4, 128, 128, 128);
  sunGradient.addColorStop(0, "#fffde4");
  sunGradient.addColorStop(0.14, "#fff4b0");
  sunGradient.addColorStop(0.34, "#ffcb57");
  sunGradient.addColorStop(0.57, "rgba(255,150,38,.52)");
  sunGradient.addColorStop(1, "rgba(255,119,20,0)");
  sunContext.fillStyle = sunGradient;
  sunContext.fillRect(0, 0, 256, 256);
  const sunTexture = new CanvasTexture(sunCanvas);
  const sun = new Sprite(new SpriteMaterial({ map: sunTexture, transparent: true, blending: AdditiveBlending, depthTest: true, depthWrite: false }));
  sun.scale.set(170, 170, 1);
  sun.renderOrder = -11;
  sun.raycast = () => undefined;

  const moonCanvas = document.createElement("canvas");
  moonCanvas.width = moonCanvas.height = 256;
  const moonContext = moonCanvas.getContext("2d");
  if (!moonContext) throw new Error("Unable to create the lunar texture");
  const moonTexture = new CanvasTexture(moonCanvas);
  const moon = new Sprite(new SpriteMaterial({ map: moonTexture, transparent: true, depthTest: true, depthWrite: false }));
  // Moon diameter is 27.3% of Earth's; its position uses the actual
  // geocentric distance below, keeping its apparent scale physically coherent.
  moon.scale.set(54.6, 54.6, 1);
  moon.renderOrder = -11;
  moon.raycast = () => undefined;

  backdrop.add(stars, sun, moon);
  scene.add(backdrop);
  const updateMoon = () => {
    const time = Astronomy.MakeTime(new Date());
    const lunarSubpoint = vectorToSubpoint(Astronomy.GeoMoon(time), time);
    const lunarEarthRadii = lunarSubpoint.distanceAu / earthRadiusAu;
    // The physical Moon is ~60 Earth radii away, which places it beyond a
    // useful interactive globe view. Keep its exact direction while using a
    // compact 18–21 Earth-radii display orbit.
    const displayedLunarEarthRadii = lunarEarthRadii * displayedMoonDistanceScale;
    moon.position.copy(globe.getCoords(lunarSubpoint.latitude, lunarSubpoint.longitude, displayedLunarEarthRadii - 1));
    drawMoonPhase(moonContext, Astronomy.MoonPhase(time));
    moonTexture.needsUpdate = true;
  };
  const updateSun = () => {
    const time = Astronomy.MakeTime(new Date());
    const solarSubpoint = vectorToSubpoint(Astronomy.GeoVector(Astronomy.Body.Sun, time, true), time);
    // The sprite's distance is display-compressed, but its direction is the
    // live geocentric solar direction used by the globe lighting and mask.
    sun.position.copy(globe.getCoords(solarSubpoint.latitude, solarSubpoint.longitude, 15));
    onSunDirectionChange(sun.position.clone().normalize());
  };
  const place = () => {
    updateSun();
    updateMoon();
  };
  place();
  const celestialUpdateTimer = window.setInterval(place, 60_000);

  return {
    place,
    dispose: () => {
      window.clearInterval(celestialUpdateTimer);
      scene.remove(backdrop);
      starsGeometry.dispose();
      starsMaterial.dispose();
      sunTexture.dispose();
      sun.material.dispose();
      moonTexture.dispose();
      moon.material.dispose();
    },
  };
};

export function GlobePicker({ locations, activeLocationId, onSelectCoordinates, onSelectLocation }: GlobePickerProps) {
  const host = useRef<HTMLDivElement>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [maskSunlitLights, setMaskSunlitLights] = useState(false);
  const [pendingPin, setPendingPin] = useState<PendingPin | null>(null);
  const [selectedTagId, setSelectedTagId] = useState<string | null>(activeLocationId);
  const selectCoordinates = useRef(onSelectCoordinates);
  const selectLocation = useRef(onSelectLocation);
  const globeInstance = useRef<GlobeInstance | null>(null);
  const markerElements = useRef(new Map<string, HTMLDivElement>());
  const activeLocation = useRef(activeLocationId);
  const locationData = useRef(locations);
  const globeReady = useRef(false);
  const lightPollutionLayer = useRef<ReturnType<typeof createLightPollutionLayer> | null>(null);
  const resumeAutoRotation = useRef<(() => void) | null>(null);
  const pendingPinData = useRef<PendingPin | null>(null);
  const selectedTag = useRef<string | null>(activeLocationId);
  pendingPinData.current = pendingPin;
  selectedTag.current = selectedTagId;

  useEffect(() => { selectCoordinates.current = onSelectCoordinates; }, [onSelectCoordinates]);
  useEffect(() => { selectLocation.current = onSelectLocation; }, [onSelectLocation]);

  useEffect(() => {
    const mount = host.current;
    if (!mount) return;

    const markers = toMarkers(locationData.current);
    const activeMarker = markers.find((marker) => marker.id === activeLocation.current) ?? markers[0];
    const elements = new Map<string, HTMLDivElement>();
    markerElements.current = elements;
    globeReady.current = false;
    const labelOffsets = new Map<string, LabelOffset>();
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const touchDevice = window.matchMedia("(pointer: coarse)").matches;
    let layoutTimer: number | null = null;
    let layoutFrame: number | null = null;
    let rotationTimer: number | null = null;
    let longPressTimer: number | null = null;
    let touchStart: { x: number; y: number } | null = null;
    let celestialBackdrop: ReturnType<typeof createCelestialBackdrop> | null = null;
    let rotated = false;
    let labelHovered = false;
    let ignoreNextGlobeClick = false;

    const clearTagSelection = () => {
      if (ignoreNextGlobeClick) {
        ignoreNextGlobeClick = false;
        return;
      }
      selectedTag.current = null;
      setSelectedTagId(null);
      resumeAutoRotation.current?.();
    };

    const scheduleLayout = () => {
      if (layoutTimer !== null) return;
      layoutTimer = window.setTimeout(() => {
        layoutTimer = null;
        layoutLabels();
      }, 70);
    };

    const updateLabelPosition = (element: HTMLDivElement, offset: LabelOffset) => {
      const label = element.querySelector<HTMLElement>("[data-globe-label]");
      const connector = element.querySelector<HTMLElement>("[data-globe-connector]");
      if (!label || !connector) return;
      const magnitude = Math.hypot(offset.x, offset.y) || 1;
      const direction = { x: offset.x / magnitude, y: offset.y / magnitude };
      // Keep every callout lead visually consistent. The small 24–30px range
      // still gives collision placement a little room without creating rails.
      const connectorLength = Math.min(30, Math.max(24, magnitude * 0.62));
      const labelDistance = connectorLength + 4;
      const horizontal = Math.abs(direction.x) >= Math.abs(direction.y);

      label.style.left = `${direction.x * labelDistance}px`;
      label.style.top = `${direction.y * labelDistance}px`;
      label.style.transform = horizontal
        ? `translate(${direction.x < 0 ? "-100%" : "0"}, -50%)`
        : `translate(-50%, ${direction.y < 0 ? "-100%" : "0"})`;
      connector.style.width = `${connectorLength}px`;
      connector.style.transform = `rotate(${Math.atan2(direction.y, direction.x) * (180 / Math.PI)}deg)`;
    };

    const overlaps = (candidate: DOMRect, placed: DOMRect) => (
      candidate.left < placed.right + 10
      && candidate.right + 10 > placed.left
      && candidate.top < placed.bottom + 8
      && candidate.bottom + 8 > placed.top
    );

    const layoutLabels = () => {
      const visible = toMarkers(locationData.current, pendingPinData.current)
        .map((marker) => ({ marker, element: elements.get(marker.id) }))
        .filter((item): item is { marker: GlobeMarker; element: HTMLDivElement } => item.element?.dataset.visible === "true")
        .sort((a, b) => a.element.getBoundingClientRect().top - b.element.getBoundingClientRect().top);
      const placed: DOMRect[] = [];

      visible.forEach(({ marker, element }, index) => {
        const label = element.querySelector<HTMLElement>("[data-globe-label]");
        const connector = element.querySelector<HTMLElement>("[data-globe-connector]");
        if (!label || !connector) return;
        const saved = labelOffsets.get(marker.id);
        const baseCandidates = [
          ...labelCandidates,
          ...labelCandidates.map(({ x, y }) => ({ x: Math.round(x * 1.24), y: Math.round(y * 1.24) })),
          ...Array.from({ length: 12 }, (_, attempt) => ({ x: element.getBoundingClientRect().left < window.innerWidth / 2 ? -66 : 66, y: -66 + attempt * 15 })),
        ];
        // Prefer the last working location, but immediately choose another short
        // callout when rotation brings neighbouring tags together.
        const candidates = saved
          ? [saved, ...baseCandidates.filter((candidate) => candidate.x !== saved.x || candidate.y !== saved.y)]
          : baseCandidates;
        const selected = candidates.find((candidate) => {
          updateLabelPosition(element, candidate);
          return !placed.some((rect) => overlaps(label.getBoundingClientRect(), rect));
        }) ?? candidates[candidates.length - 1];
        updateLabelPosition(element, selected);
        labelOffsets.set(marker.id, selected);
        label.style.opacity = "1";
        connector.style.opacity = "1";
        placed.push(label.getBoundingClientRect());
      });
    };

    try {
      const keyLight = new DirectionalLight(0xfff3df, 1.15);
      keyLight.position.set(3, 2, 4);
      const oceanMaterial = new MeshPhongMaterial({
        color: new Color("#131311"),
        emissive: new Color("#020202"),
        specular: new Color("#5c5143"),
        shininess: 8,
        transparent: false,
        opacity: 1,
        depthTest: true,
        depthWrite: true,
      });
      const landCapMaterial = new MeshBasicMaterial({ color: "#555249", side: DoubleSide, transparent: false, opacity: 1, depthTest: true, depthWrite: true });
      const landSideMaterial = new MeshBasicMaterial({ color: "#37342f", side: DoubleSide, transparent: false, opacity: 1, depthTest: true, depthWrite: true });
      const globe = new Globe(mount, { animateIn: false, waitForGlobeReady: true })
        .width(Math.max(mount.clientWidth, 1))
        .height(Math.max(mount.clientHeight, 1))
        .backgroundColor("#080807")
        .globeMaterial(oceanMaterial)
        .lights([new AmbientLight(0xb0b0aa, 0.26), keyLight])
        .showAtmosphere(false)
        .showGraticules(false)
        .htmlElementsData(markers)
        .htmlLat("lat")
        .htmlLng("lng")
        .htmlAltitude(0.018)
        .htmlElement((data) => {
          const marker = data as GlobeMarker;
          const element = document.createElement("div");
          element.dataset.visible = "false";
          element.style.cssText = "position:relative;display:block;width:1px;height:1px;overflow:visible;opacity:0;transition:opacity 160ms ease;";

          const dot = document.createElement("button");
          dot.type = "button";
          dot.setAttribute("aria-label", `Select ${marker.name}`);
          dot.style.cssText = "position:absolute;left:0;top:0;width:22px;height:22px;transform:translate(-50%,-50%);border:0;border-radius:999px;background:transparent;padding:0;cursor:pointer;";
          const core = document.createElement("span");
          core.dataset.globeMarkerCore = "";
          core.style.cssText = "position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);border:1px solid #eff8ff;border-radius:999px;";
          styleMarkerCore(core, marker.id === selectedTag.current);
          dot.append(core);

          const connector = document.createElement("span");
          connector.dataset.globeConnector = "";
          connector.style.cssText = "position:absolute;left:0;top:0;height:1px;background:rgba(210,235,255,.74);transform-origin:0 50%;transition:opacity 140ms ease;";
          const label = document.createElement("button");
          label.type = "button";
          label.dataset.globeLabel = "";
          label.setAttribute("aria-label", `Select ${marker.name}`);
          label.textContent = marker.name;
          label.style.cssText = labelStyle;
          const activate = (event: Event) => {
            event.stopPropagation();
            ignoreNextGlobeClick = true;
            if (marker.id === pendingPinMarkerId) {
              labelHovered = false;
              setPendingPin(null);
              resumeAutoRotation.current?.();
              return;
            }
            if (selectedTag.current === marker.id) {
              labelHovered = false;
              selectedTag.current = null;
              setSelectedTagId(null);
              resumeAutoRotation.current?.();
              return;
            }
            selectedTag.current = marker.id;
            setSelectedTagId(marker.id);
            rotated = false;
            if (rotationTimer !== null) window.clearTimeout(rotationTimer);
            rotationTimer = null;
            globe.controls().autoRotate = false;
            selectLocation.current(marker.id);
          };
          dot.addEventListener("click", activate);
          label.addEventListener("click", activate);
          element.addEventListener("mouseenter", () => {
            labelHovered = true;
            label.style.backgroundColor = "rgba(17,47,79,.95)";
            label.style.boxShadow = "0 0 18px rgba(117,192,255,.32)";
            globe.controls().autoRotate = false;
          });
          element.addEventListener("mouseleave", () => {
            labelHovered = false;
            label.style.backgroundColor = "rgba(4,10,19,.76)";
            label.style.boxShadow = "0 3px 12px rgba(0,0,0,.2)";
            globe.controls().autoRotate = rotated && !reducedMotion && !touchDevice;
          });
          element.append(dot, connector, label);
          elements.set(marker.id, element);
          scheduleLayout();
          return element;
        })
        .htmlElementVisibilityModifier((element, isVisible) => {
          const visible = String(isVisible);
          if (element.dataset.visible === visible) return;
          element.dataset.visible = visible;
          element.style.opacity = isVisible ? "1" : "0";
          element.style.pointerEvents = isVisible ? "auto" : "none";
          scheduleLayout();
        })
        .htmlTransitionDuration(0)
        .polygonsData(continents)
        .polygonGeoJsonGeometry("geometry")
        .polygonCapMaterial(() => landCapMaterial)
        .polygonSideMaterial(() => landSideMaterial)
        .polygonStrokeColor(() => "rgba(242, 238, 228, 0.32)")
        .polygonAltitude(0.007)
        .polygonsTransitionDuration(0)
        .onGlobeClick(clearTagSelection)
        .onPolygonClick(() => clearTagSelection());

      globe.renderer().setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
      globeInstance.current = globe;
      const canvas = globe.renderer().domElement;
      const showPinCandidate = (coordinates: { lat: number; lng: number }, trigger: PendingPin["trigger"]) => {
        rotated = false;
        if (rotationTimer !== null) window.clearTimeout(rotationTimer);
        rotationTimer = null;
        globe.controls().autoRotate = false;
        setPendingPin({
          latitude: Number(coordinates.lat.toFixed(4)),
          longitude: Number(coordinates.lng.toFixed(4)),
          trigger,
        });
      };
      const showPinCandidateAtPointer = (event: MouseEvent) => {
        event.preventDefault();
        const bounds = canvas.getBoundingClientRect();
        const coordinates = globe.toGlobeCoords(event.clientX - bounds.left, event.clientY - bounds.top);
        if (coordinates) showPinCandidate(coordinates, "Right-click");
      };
      const clearLongPress = () => {
        if (longPressTimer !== null) window.clearTimeout(longPressTimer);
        longPressTimer = null;
        touchStart = null;
      };
      const startLongPress = (event: PointerEvent) => {
        if (event.pointerType !== "touch" || !event.isPrimary) return;
        touchStart = { x: event.clientX, y: event.clientY };
        longPressTimer = window.setTimeout(() => {
          longPressTimer = null;
          const bounds = canvas.getBoundingClientRect();
          const coordinates = globe.toGlobeCoords(event.clientX - bounds.left, event.clientY - bounds.top);
          if (!coordinates) return;
          showPinCandidate(coordinates, "Long press");
        }, 550);
      };
      const cancelLongPressOnMove = (event: PointerEvent) => {
        if (!touchStart || event.pointerType !== "touch") return;
        if (Math.hypot(event.clientX - touchStart.x, event.clientY - touchStart.y) > 12) clearLongPress();
      };
      canvas.addEventListener("pointerdown", startLongPress);
      canvas.addEventListener("pointermove", cancelLongPressOnMove);
      canvas.addEventListener("pointerup", clearLongPress);
      canvas.addEventListener("pointercancel", clearLongPress);
      canvas.addEventListener("contextmenu", showPinCandidateAtPointer);
      const pollutionLayer = createLightPollutionLayer(globe, keyLight.position);
      lightPollutionLayer.current = pollutionLayer;
      celestialBackdrop = createCelestialBackdrop(globe, (sunDirection) => {
        keyLight.position.copy(sunDirection).multiplyScalar(5);
        pollutionLayer.setSunlightDirection(sunDirection);
      });
      const controls = globe.controls();
      controls.enablePan = false;
      controls.enableDamping = true;
      controls.dampingFactor = 0.07;
      controls.autoRotate = false;
      const resumeSpin = () => {
        if (reducedMotion || touchDevice) return;
        rotated = true;
        controls.autoRotate = !labelHovered;
      };
      resumeAutoRotation.current = resumeSpin;
      const updateRotationSpeed = () => {
        const distance = globe.camera().position.distanceTo(controls.target);
        const zoomRatio = Math.max(0, Math.min(1, (distance - controls.minDistance) / (controls.maxDistance - controls.minDistance)));
        controls.autoRotateSpeed = 0.055 + 0.3 * Math.pow(zoomRatio, 0.8);
      };
      updateRotationSpeed();
      controls.minDistance = 130;
      controls.maxDistance = 520;
      globe.pointOfView({ lat: activeMarker?.latitude ?? 24, lng: activeMarker?.longitude ?? -20, altitude: 2.05 }, 0);
      globe.onGlobeReady(() => {
        const currentMarkers = toMarkers(locationData.current);
        const currentActive = currentMarkers.find((marker) => marker.id === activeLocation.current) ?? currentMarkers[0];
        globe.pointOfView({ lat: currentActive?.latitude ?? 24, lng: currentActive?.longitude ?? -20, altitude: 2.05 }, 0);
        celestialBackdrop?.place();
        globeReady.current = true;
        scheduleLayout();
        if (!reducedMotion && !touchDevice) {
          rotationTimer = window.setTimeout(() => {
            resumeSpin();
          }, 850);
        }
      });

      const handleControlsChange = () => {
        updateRotationSpeed();
        if (layoutFrame !== null) return;
        layoutFrame = window.requestAnimationFrame(() => {
          layoutFrame = null;
          scheduleLayout();
        });
      };
      controls.addEventListener("change", handleControlsChange);
      const resize = () => {
        globe.width(mount.clientWidth).height(mount.clientHeight);
        scheduleLayout();
      };
      const observer = new ResizeObserver(resize);
      observer.observe(mount);
      window.addEventListener("resize", resize);

      return () => {
        observer.disconnect();
        window.removeEventListener("resize", resize);
        controls.removeEventListener("change", handleControlsChange);
        canvas.removeEventListener("pointerdown", startLongPress);
        canvas.removeEventListener("pointermove", cancelLongPressOnMove);
        canvas.removeEventListener("pointerup", clearLongPress);
        canvas.removeEventListener("pointercancel", clearLongPress);
        canvas.removeEventListener("contextmenu", showPinCandidateAtPointer);
        clearLongPress();
        if (layoutTimer !== null) window.clearTimeout(layoutTimer);
        if (layoutFrame !== null) window.cancelAnimationFrame(layoutFrame);
        if (rotationTimer !== null) window.clearTimeout(rotationTimer);
        pollutionLayer.dispose();
        if (lightPollutionLayer.current === pollutionLayer) lightPollutionLayer.current = null;
        celestialBackdrop?.dispose();
        elements.clear();
        if (resumeAutoRotation.current === resumeSpin) resumeAutoRotation.current = null;
        if (globeInstance.current === globe) globeInstance.current = null;
        globeReady.current = false;
        globe.pauseAnimation();
        globe._destructor();
        mount.replaceChildren();
      };
    } catch {
      setUnavailable(true);
    }
  }, []);

  useEffect(() => {
    lightPollutionLayer.current?.setDaylightMask(maskSunlitLights);
  }, [maskSunlitLights]);

  useEffect(() => {
    const globe = globeInstance.current;
    if (!globe) return;
    globe.htmlElementsData(toMarkers(locationData.current, pendingPin));
  }, [pendingPin]);

  useEffect(() => {
    markerElements.current.forEach((element, id) => {
      const core = element.querySelector<HTMLElement>("[data-globe-marker-core]");
      if (core) styleMarkerCore(core, id === selectedTagId);
    });
  }, [selectedTagId]);

  useEffect(() => {
    activeLocation.current = activeLocationId;
    const globe = globeInstance.current;
    const active = locations.find((location) => location.id === activeLocationId);

    if (!globe || !active) return;
    if (globeReady.current) {
      const currentView = globe.pointOfView();
      globe.pointOfView({ lat: active.latitude, lng: active.longitude, altitude: currentView.altitude }, 1100);
    }
  }, [activeLocationId, locations]);

  useEffect(() => {
    locationData.current = locations;
    const globe = globeInstance.current;
    if (!globe) return;

    const markers = toMarkers(locations, pendingPinData.current);
    const validIds = new Set(markers.map((marker) => marker.id));
    markerElements.current.forEach((_element, id) => {
      if (!validIds.has(id)) markerElements.current.delete(id);
    });
    // This changes only the marker/tag layers. The renderer, terrain, and
    // camera persist, so a newly added location can receive a smooth fly-to.
    globe.htmlElementsData(markers);
  }, [locations]);

  const active = locations.find((location) => location.id === activeLocationId) ?? locations[0];
  const confirmPin = () => {
    if (!pendingPin) return;
    selectCoordinates.current(pendingPin.latitude, pendingPin.longitude);
    setPendingPin(null);
  };

  return (
    <section className="globe-picker">
      <div className="globe-canvas" ref={host} aria-label="Interactive globe with saved observing locations. Drag to rotate, scroll to zoom, and right-click or long-press to choose a new location." />
      <div className="globe-overlay" aria-hidden="true">
        <p><Rotate3D size={15} /> Sky atlas</p>
        <strong>Drag to rotate · scroll to zoom · right-click or long-press to choose a new site</strong>
        {active && <small><Crosshair size={14} /> {active.name} · {active.latitude.toFixed(2)}°, {active.longitude.toFixed(2)}°</small>}
      </div>
      {pendingPin && <div className="globe-pin-confirm" role="status" aria-live="polite">
        <MapPin size={17} aria-hidden="true" />
        <div><span>{pendingPin.trigger} location</span><strong>{pendingPin.latitude.toFixed(2)}°, {pendingPin.longitude.toFixed(2)}°</strong><small>Confirm to add this pin</small></div>
        <button type="button" onClick={confirmPin}><MapPin size={14} /> Pin location</button>
        <button type="button" className="dismiss-pin" onClick={() => { setPendingPin(null); resumeAutoRotation.current?.(); }} aria-label="Cancel pin"><X size={16} /></button>
      </div>}
      <label className={`globe-light-control${maskSunlitLights ? " on" : ""}`} title="Hide artificial-light dots in full daylight, with a broad dawn and dusk fade.">
        <Sun size={14} aria-hidden="true" />
        <span>Hide sunlit dots</span>
        <input
          type="checkbox"
          checked={maskSunlitLights}
          onChange={(event) => setMaskSunlitLights(event.target.checked)}
          aria-label="Hide light-pollution dots in full daylight, with a dawn and dusk fade"
        />
        <i aria-hidden="true" />
      </label>
      {unavailable && <p className="globe-fallback">WebGL is unavailable. Use place search or paste coordinates to add a site.</p>}
    </section>
  );
}
