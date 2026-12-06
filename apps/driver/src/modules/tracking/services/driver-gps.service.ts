export type GpsSnapshot = {
  lat: number;
  lng: number;
  accuracy?: number;
  heading?: number;
  speed?: number;
  capturedAt: string;
};

export type DriverGpsOptions = {
  minUpdateMs?: number;
  minDistanceMeters?: number;
};

const toRad = (deg: number) => (deg * Math.PI) / 180;
const distanceMeters = (a: GpsSnapshot, b: GpsSnapshot) => {
  const earth = 6371000;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const q = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * earth * Math.atan2(Math.sqrt(q), Math.sqrt(1 - q));
};

export const createDriverGpsService = (options: DriverGpsOptions = {}) => {
  const minUpdateMs = options.minUpdateMs ?? 8000;
  const minDistanceMeters = options.minDistanceMeters ?? 20;
  let stopWatch: (() => void) | undefined;
  const stop = () => {
    stopWatch?.();
    stopWatch = undefined;
  };

  return {
    start(onSnapshot: (snapshot: GpsSnapshot) => void, onError: (message: string, fatal: boolean) => void) {
      stop();
      const geolocation = navigator.geolocation;
      if (!geolocation) {
        onError('Dit apparaat kan geen GPS-locatie delen.', true);
        return;
      }
      let active = true;
      let lastSent: GpsSnapshot | undefined;
      const watchId = geolocation.watchPosition((position) => {
        if (!active) return;
        const snapshot: GpsSnapshot = {
          lat: position.coords.latitude,
          lng: position.coords.longitude,
          accuracy: position.coords.accuracy,
          heading: position.coords.heading ?? undefined,
          speed: position.coords.speed ?? undefined,
          capturedAt: new Date(position.timestamp).toISOString()
        };
        if (lastSent) {
          const elapsed = position.timestamp - Date.parse(lastSent.capturedAt);
          if (elapsed < minUpdateMs && distanceMeters(lastSent, snapshot) < minDistanceMeters) return;
        }
        lastSent = snapshot;
        onSnapshot(snapshot);
      }, (error) => {
        if (!active) return;
        const denied = error.code === error.PERMISSION_DENIED;
        onError(denied ? 'Locatietoegang is geweigerd. Delen is gestopt.' : 'Wachten op een nieuwe GPS-positie.', denied);
      }, { enableHighAccuracy: true, maximumAge: 4000, timeout: 12000 });
      stopWatch = () => {
        active = false;
        geolocation.clearWatch(watchId);
      };
    },
    stop
  };
};
