import type { Coordinate } from '../models/coordinates';
import type { TripRouteModel, TripRouteSegment } from '../models/routes';
import type { DriverLiveMarker } from '../models/tracking';

export type EtaTelemetryPoint = {
  coordinate: Coordinate;
  observedAt: string;
  speedKph?: number;
};

export type EtaContext = {
  route: TripRouteModel;
  driver: DriverLiveMarker;
  telemetry: EtaTelemetryPoint;
  staleAfterMs?: number;
  trafficMultiplier?: number;
  minimumOperationalSpeedKph?: number;
};

export type RouteProgressEstimate = {
  completedDistanceMeters: number;
  remainingDistanceMeters: number;
  completionRatio: number;
  currentSegmentId?: string;
};

export type EtaDiagnostics = {
  telemetryAgeMs: number;
  staleTelemetry: boolean;
  effectiveSpeedKph: number;
  fallbackToRouteDuration: boolean;
  estimatedArrivalAt?: string;
};

export type EtaResult = {
  etaSeconds?: number;
  progress: RouteProgressEstimate;
  diagnostics: EtaDiagnostics;
};

export type EtaCalculator = {
  calculate(context: EtaContext): EtaResult;
};

const EARTH_RADIUS_METERS = 6_371_000;

const toRadians = (value: number): number => (value * Math.PI) / 180;

const isCoordinate = ({ lat, lng }: Coordinate): boolean =>
  Number.isFinite(lat) && Math.abs(lat) <= 90 && Number.isFinite(lng) && Math.abs(lng) <= 180;

function projectSegment(segment: TripRouteSegment, coordinate: Coordinate) {
  if (segment.polyline.length < 2 || !segment.polyline.every(isCoordinate)) return;
  const longitudeScale = Math.cos(toRadians(coordinate.lat));
  const relative = ({ lat, lng }: Coordinate) => ({
    x: toRadians(((lng - coordinate.lng + 540) % 360) - 180) * longitudeScale * EARTH_RADIUS_METERS,
    y: toRadians(lat - coordinate.lat) * EARTH_RADIUS_METERS,
  });
  let closestDistance = Infinity;
  let distanceAtClosestPoint = 0;
  let length = 0;
  let previous = relative(segment.polyline[0]);
  for (const point of segment.polyline.slice(1)) {
    const next = relative(point);
    const dx = next.x - previous.x;
    const dy = next.y - previous.y;
    const squaredLength = dx * dx + dy * dy;
    if (squaredLength > 0) {
      const along = Math.max(0, Math.min(1, -(previous.x * dx + previous.y * dy) / squaredLength));
      const distance = Math.hypot(previous.x + dx * along, previous.y + dy * along);
      const edgeLength = Math.sqrt(squaredLength);
      if (distance < closestDistance) {
        closestDistance = distance;
        distanceAtClosestPoint = length + edgeLength * along;
      }
      length += edgeLength;
    }
    previous = next;
  }
  if (length > 0) return { distance: closestDistance, fraction: distanceAtClosestPoint / length };
}

function estimateRouteProgress(route: TripRouteModel, coordinate: Coordinate): RouteProgressEstimate | undefined {
  if (!isCoordinate(coordinate) || !Number.isFinite(route.totalDistanceMeters) || route.totalDistanceMeters <= 0) return;
  let closestDistance = 25;
  let progress: RouteProgressEstimate | undefined;
  let priorDistance = 0;
  for (const segment of route.segments) {
    if (!Number.isFinite(segment.distanceMeters) || segment.distanceMeters < 0) return;
    const point = projectSegment(segment, coordinate);
    if (point && point.distance < closestDistance) {
      closestDistance = point.distance;
      const completedDistanceMeters = Math.min(route.totalDistanceMeters, priorDistance + segment.distanceMeters * point.fraction);
      progress = {
        completedDistanceMeters,
        remainingDistanceMeters: route.totalDistanceMeters - completedDistanceMeters,
        completionRatio: completedDistanceMeters / route.totalDistanceMeters,
        currentSegmentId: segment.id,
      };
    }
    priorDistance += segment.distanceMeters;
  }
  return progress;
}

const toKphFromMetersPerSecond = (value: number): number => value * 3.6;

export const defaultEtaCalculator: EtaCalculator = {
  calculate: ({
    route,
    driver,
    telemetry,
    staleAfterMs = 20_000,
    trafficMultiplier = 1,
    minimumOperationalSpeedKph = 8,
  }) => {
    const now = Date.now();
    const telemetryAgeMs = now - Date.parse(telemetry.observedAt);
    const staleTelemetry = !Number.isFinite(telemetryAgeMs) || telemetryAgeMs < 0 || telemetryAgeMs > staleAfterMs;
    const observedProgress = !staleTelemetry && driver.status !== 'offline'
      ? estimateRouteProgress(route, telemetry.coordinate)
      : undefined;
    const progress = observedProgress ?? {
      completedDistanceMeters: 0,
      remainingDistanceMeters: Number.isFinite(route.totalDistanceMeters) ? Math.max(route.totalDistanceMeters, 0) : 0,
      completionRatio: 0,
    };
    const reportedSpeedKph = driver.speedKph ?? telemetry.speedKph;
    const hasReportedSpeed = typeof reportedSpeedKph === 'number' && Number.isFinite(reportedSpeedKph) && reportedSpeedKph > 0;
    const routeSpeedKph = Number.isFinite(route.totalDurationSeconds) && route.totalDurationSeconds > 0
      ? toKphFromMetersPerSecond(route.totalDistanceMeters / route.totalDurationSeconds)
      : NaN;
    const derivedSpeedKph = hasReportedSpeed ? reportedSpeedKph : routeSpeedKph;
    const effectiveSpeedKph = Math.max(derivedSpeedKph / Math.max(trafficMultiplier, 0.4), minimumOperationalSpeedKph);
    const diagnostics = {
      telemetryAgeMs,
      staleTelemetry,
      effectiveSpeedKph: Number.isFinite(effectiveSpeedKph) ? effectiveSpeedKph : 0,
      fallbackToRouteDuration: false,
    };
    if (!observedProgress || !Number.isFinite(effectiveSpeedKph) || effectiveSpeedKph <= 0) {
      return { progress, diagnostics };
    }
    const etaSeconds = Math.round(progress.remainingDistanceMeters * 3.6 / effectiveSpeedKph);
    const arrival = new Date(now + etaSeconds * 1000);
    if (!Number.isFinite(arrival.getTime())) return { progress, diagnostics };
    return {
      etaSeconds,
      progress,
      diagnostics: {
        ...diagnostics,
        fallbackToRouteDuration: !hasReportedSpeed,
        estimatedArrivalAt: arrival.toISOString(),
      },
    };
  },
};
