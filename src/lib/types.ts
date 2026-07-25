export interface PlannerLocation {
  name: string;
  latitude: number;
  longitude: number;
  elevation: number;
  bortle: number;
  timezone: string;
  region?: string;
}

export interface PlannerSettings {
  horizonThreshold: number;
  bortleScale: number;
  focalLength: number;
  cropFactor: number;
}
