import { useEffect, useRef } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';

function iconHtml(kind, label) {
  if (kind === 'tour') {
    return `<span class="tour-stop"><span class="tour-stop-number">${label}</span></span>`;
  }
  return `<span class="wander-pin ${kind}"><span class="wander-pin-core"></span></span>`;
}

function makeIcon(kind, label = '') {
  return L.divIcon({
    className: `wander-map-icon ${kind}`,
    html: iconHtml(kind, label),
    iconSize: kind === 'tour' ? [30, 30] : [30, 30],
    iconAnchor: [15, 15],
  });
}

function haversine(a, b) {
  const R = 6371000;
  const p1 = (a[0] * Math.PI) / 180;
  const p2 = (b[0] * Math.PI) / 180;
  const dp = ((b[0] - a[0]) * Math.PI) / 180;
  const dl = ((b[1] - a[1]) * Math.PI) / 180;
  const h = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

function simplifyLine(coords, maxPoints = 900) {
  if (!coords || coords.length <= maxPoints) return coords || [];
  const step = Math.ceil(coords.length / maxPoints);
  const out = [];
  for (let i = 0; i < coords.length; i += step) out.push(coords[i]);
  const last = coords[coords.length - 1];
  if (out[out.length - 1] !== last) out.push(last);
  return out;
}

function cumulativeDistances(coords) {
  const cum = [0];
  for (let i = 1; i < coords.length; i += 1) {
    cum.push(cum[i - 1] + haversine(coords[i - 1], coords[i]));
  }
  return cum;
}

function pointAtDistance(coords, cum, distance) {
  const total = cum[cum.length - 1] || 1;
  const target = Math.max(0, Math.min(total, distance));
  let lo = 0;
  let hi = cum.length - 1;
  while (lo < hi - 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (cum[mid] <= target) lo = mid;
    else hi = mid;
  }
  const span = cum[hi] - cum[lo] || 1;
  const t = (target - cum[lo]) / span;
  return [
    coords[lo][0] + (coords[hi][0] - coords[lo][0]) * t,
    coords[lo][1] + (coords[hi][1] - coords[lo][1]) * t,
  ];
}

export default function MapView({
  destination,
  origin,
  geometry,
  stops = null,
  legDistances = null,
  playKey = 0,
  animate = true,
  onActiveStop,
}) {
  const containerRef = useRef(null);
  const mapRef = useRef(null);
  const layerRef = useRef(null);
  const onActiveStopRef = useRef(onActiveStop);
  onActiveStopRef.current = onActiveStop;

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return undefined;
    const map = L.map(containerRef.current, {
      center: [20, 10],
      zoom: 2,
      zoomControl: true,
      attributionControl: true,
      worldCopyJump: true,
    });
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; OpenStreetMap contributors',
    }).addTo(map);
    mapRef.current = map;
    layerRef.current = L.layerGroup().addTo(map);
    let observer = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => {
        if (mapRef.current) mapRef.current.invalidateSize();
      });
      observer.observe(containerRef.current);
    }
    return () => {
      observer?.disconnect();
      map.remove();
      mapRef.current = null;
      layerRef.current = null;
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    const group = layerRef.current;
    if (!map || !group) return undefined;
    group.clearLayers();
    let animationFrame = 0;
    const markerEls = [];
    const points = [];
    const usingTourStops = Array.isArray(stops) && stops.length >= 2;
    const markerStops = usingTourStops
      ? stops
      : [origin, destination].filter((p) => p && Number.isFinite(Number(p.lat)) && Number.isFinite(Number(p.lon)));

    markerStops.forEach((place, index) => {
      const lat = Number(place.lat);
      const lon = Number(place.lon);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
      const p = [lat, lon];
      points.push(p);
      let kind = usingTourStops ? 'tour' : 'origin';
      if (!usingTourStops && destination && place === destination) kind = 'dest';
      if (!usingTourStops && origin && place === origin) kind = 'origin';
      const marker = L.marker(p, {
        icon: makeIcon(kind, index + 1),
        title: place.name || (kind === 'origin' ? 'Your location' : kind === 'dest' ? 'Destination' : `Stop ${index + 1}`),
      }).addTo(group);
      marker.bindPopup(place.name || `Stop ${index + 1}`);
      markerEls.push(marker);
    });

    let coords = (geometry && Array.isArray(geometry.coordinates) ? geometry.coordinates : []).filter(
      (pair) => Array.isArray(pair) && pair.length >= 2,
    );
    let polyline = null;
    let dot = null;
    let dashLine = null;
    if (coords.length > 1) {
      coords = simplifyLine(coords, 950);
      // Leaflet uses [lat, lon]
      const line = coords.map(([lon, lat]) => [lat, lon]);
      dashLine = L.polyline(line, {
        color: '#5de4ff',
        weight: 5,
        opacity: 0.88,
        lineCap: 'round',
        className: 'route-line-glow',
      }).addTo(group);
      polyline = L.polyline(line, {
        color: '#bff6ff',
        weight: 2,
        opacity: 0.75,
        lineCap: 'round',
        dashArray: '2 11',
        className: 'route-dash-flow',
      }).addTo(group);
    }

    if (points.length === 1) {
      map.setView(points[0], 11, { animate: true });
    } else if (points.length > 1) {
      map.fitBounds(L.latLngBounds(points).pad(0.22), { animate: true, maxZoom: 13 });
    }

    const reducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (coords.length > 1 && animate) {
      const lineLatLngs = coords.map(([lon, lat]) => [lat, lon]);
      const cum = cumulativeDistances(lineLatLngs);
      const total = cum[cum.length - 1] || 1;
      const stopCount = Math.max(2, markerStops.length);
      let legMeters;
      if (Array.isArray(legDistances) && legDistances.length >= stopCount - 1) {
        legMeters = legDistances.map((km) => Number(km) * 1000);
      } else {
        legMeters = Array.from({ length: stopCount - 1 }, () => total / (stopCount - 1));
      }
      const legCum = [0];
      for (const leg of legMeters) legCum.push(legCum[legCum.length - 1] + leg);
      const maxLeg = legCum[legCum.length - 1] || 1;
      const scaledCum = legCum.map((v) => (v / maxLeg) * total);

      const startPosition = pointAtDistance(lineLatLngs, cum, 0);
      dot = L.marker(startPosition, {
        icon: L.divIcon({
          className: 'wander-moving-wrap',
          html: '<span class="wander-moving-dot"><span></span></span>',
          iconSize: [24, 24],
          iconAnchor: [12, 12],
        }),
        zIndexOffset: 1000,
        interactive: false,
      }).addTo(group);
      let activeStop = -1;
      const setActive = (index) => {
        if (index === activeStop) return;
        activeStop = index;
        markerEls.forEach((marker, i) => {
          const el = marker.getElement();
          if (el) el.classList.toggle('is-active', i === index);
        });
        if (typeof onActiveStopRef.current === 'function') onActiveStopRef.current(index);
      };
      setActive(0);

      if (reducedMotion) {
        dot.setLatLng(pointAtDistance(lineLatLngs, cum, total));
        setActive(Math.max(0, stopCount - 1));
      } else {
        const duration = Math.min(15000, Math.max(4800, stopCount * 1700));
        const started = performance.now();
        const tick = (now) => {
          const progress = Math.min(1, (now - started) / duration);
          const eased = progress < 0.5 ? 2 * progress * progress : 1 - (-2 * progress + 2) ** 2 / 2;
          const target = total * eased;
          const pos = pointAtDistance(lineLatLngs, cum, target);
          if (dot) dot.setLatLng(pos);
          let idx = 0;
          while (idx < scaledCum.length - 1 && target >= scaledCum[idx + 1]) idx += 1;
          setActive(Math.min(idx, stopCount - 1));
          if (progress < 1) animationFrame = requestAnimationFrame(tick);
        };
        animationFrame = requestAnimationFrame(tick);
      }
    }

    return () => {
      if (animationFrame) cancelAnimationFrame(animationFrame);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [destination, origin, geometry, stops, legDistances, playKey, animate]);

  return <div ref={containerRef} className="map-view" aria-label="Interactive map" />;
}
