/** Map of the corridor on Amazon Location Service (MapLibre), with live vehicles and hazards. */
import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import maplibregl, { type GeoJSONSource, type StyleSpecification } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { config } from "../config";
import { fromChainage, km, sliceCorridor, towards, type Corridor } from "../corridor";
import type { State } from "../store";
import type { VehiclePos } from "../types";
import { KIND_COLOR } from "./colors";

export interface MapHandle {
  flyTo(target: { lon: number; lat: number } | { chainageM: number }): void;
}

interface Props {
  corridor: Corridor | null;
  state: State;
  vehicles: VehiclePos[];
}

/** Fallback for local development without an Amazon Location key: OpenStreetMap raster, darkened. */
const OSM_STYLE: StyleSpecification = {
  version: 8,
  sources: {
    osm: {
      type: "raster",
      tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"],
      tileSize: 256,
      attribution: "© OpenStreetMap contributors",
      maxzoom: 19,
    },
  },
  layers: [
    { id: "bg", type: "background", paint: { "background-color": "#141c24" } },
    {
      id: "osm", type: "raster", source: "osm",
      paint: { "raster-saturation": -0.85, "raster-brightness-max": 0.42, "raster-contrast": 0.1 },
    },
  ],
};

function styleUrl(): string | StyleSpecification {
  if (!config.mapApiKey) return OSM_STYLE;
  return (
    `https://maps.geo.${config.locationRegion}.amazonaws.com/v2/styles/${config.mapStyle}/descriptor` +
    `?key=${encodeURIComponent(config.mapApiKey)}&color-scheme=Dark`
  );
}

const fc = (features: GeoJSON.Feature[]): GeoJSON.FeatureCollection => ({ type: "FeatureCollection", features });
const line = (coords: [number, number][], props: Record<string, unknown>): GeoJSON.Feature => ({
  type: "Feature", properties: props, geometry: { type: "LineString", coordinates: coords },
});

export const MapView = forwardRef<MapHandle, Props>(function MapView({ corridor, state, vehicles }, ref) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<maplibregl.Map | null>(null);
  const ready = useRef(false);
  const [mapReady, setMapReady] = useState(false);
  const markers = useRef(new Map<string, maplibregl.Marker>());
  /** The corridor's bounds, refitted on resize until the user moves the map themselves. */
  const fit = useRef<maplibregl.LngLatBounds | null>(null);
  const userMoved = useRef(false);

  useImperativeHandle(ref, () => ({
    flyTo(target) {
      if (!map.current) return;
      let center: [number, number] | null = null;
      if ("chainageM" in target) center = corridor ? fromChainage(corridor, target.chainageM) : null;
      else center = [target.lon, target.lat];
      if (center) {
        userMoved.current = true;
        map.current.flyTo({ center, zoom: 13, speed: 1.4 });
      }
    },
  }), [corridor]);

  // Create the map once.
  useEffect(() => {
    if (!el.current) return;
    const m = new maplibregl.Map({
      container: el.current,
      style: styleUrl(),
      center: [77.8, 27.85],
      zoom: 8,
      attributionControl: { compact: true },
    });
    m.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-left");
    m.on("load", () => {
      m.addSource("corridor", { type: "geojson", data: fc([]) });
      m.addSource("fogrisk", { type: "geojson", data: fc([]) });
      m.addSource("walls", { type: "geojson", data: fc([]) });
      m.addSource("vehicles", { type: "geojson", data: fc([]) });

      m.addLayer({ id: "corridor", type: "line", source: "corridor",
        paint: { "line-color": "#3a4b5a", "line-width": 9, "line-opacity": 0.9 },
        layout: { "line-cap": "round", "line-join": "round" } });
      m.addLayer({ id: "fogrisk", type: "line", source: "fogrisk",
        paint: {
          "line-color": "#dfe7ec",
          "line-opacity": ["match", ["get", "risk"], "very_dense", 0.75, "dense", 0.4, 0],
          "line-width": 16, "line-blur": 8,
          "line-offset": ["*", ["get", "dir"], 6],
        } });
      m.addLayer({ id: "walls", type: "line", source: "walls",
        paint: {
          "line-color": "#f5a524", "line-width": 7,
          "line-offset": ["*", ["get", "dir"], 6],
        },
        layout: { "line-cap": "round" } });
      m.addLayer({ id: "vehicles", type: "circle", source: "vehicles",
        paint: {
          "circle-radius": ["case", ["get", "real"], 7, 4.5],
          "circle-color": ["get", "color"],
          "circle-opacity": ["case", ["get", "real"], 1, 0.85],
          "circle-stroke-color": "#e6edf2",
          "circle-stroke-width": ["case", ["get", "real"], 2.5, 0],
        } });

      ready.current = true;
      setMapReady(true);
      m.fire("kohra:ready");
    });
    map.current = m;
    // The grid can settle after the map is created; keep the canvas matched to its box.
    const ro = new ResizeObserver(() => {
      m.resize();
      if (fit.current && !userMoved.current) m.fitBounds(fit.current, { padding: 60, duration: 0 });
    });
    const touched = (e: { originalEvent?: unknown }) => {
      if (e.originalEvent) userMoved.current = true;
    };
    m.on("dragstart", touched);
    m.on("zoomstart", touched);
    ro.observe(el.current);
    return () => {
      ro.disconnect();
      ready.current = false;
      m.remove();
      map.current = null;
    };
  }, []);

  // Corridor line and initial framing.
  useEffect(() => {
    const m = map.current;
    if (!m || !corridor) return;
    const apply = () => {
      (m.getSource("corridor") as GeoJSONSource).setData(fc([line(corridor.coords, {})]));
      const b = new maplibregl.LngLatBounds();
      corridor.coords.forEach((c) => b.extend(c));
      fit.current = b;
      m.resize();
      m.fitBounds(b, { padding: 60, duration: 0 });
    };
    if (ready.current) apply(); else m.once("kohra:ready", apply);
  }, [corridor]);

  // Fog risk, fog walls, vehicles.
  useEffect(() => {
    const m = map.current;
    if (!m || !ready.current || !corridor) return;
    const segs = state.fogRisk?.segments ?? [];
    (m.getSource("fogrisk") as GeoJSONSource).setData(
      fc(segs.filter((s) => s.risk !== "low").map((s) => line(sliceCorridor(corridor, s.fromM, s.toM), { risk: s.risk, dir: s.dir }))),
    );
    (m.getSource("walls") as GeoJSONSource).setData(
      fc(Object.values(state.walls).map((w) => line(sliceCorridor(corridor, w.chainageStartM, w.chainageEndM), { dir: w.dir }))),
    );
  }, [state.fogRisk, state.walls, corridor, mapReady]);

  useEffect(() => {
    const m = map.current;
    if (!m || !ready.current) return;
    (m.getSource("vehicles") as GeoJSONSource | undefined)?.setData(
      fc(vehicles.map((v) => ({
        type: "Feature",
        properties: { color: KIND_COLOR[v.kind] ?? "#e6edf2", real: !v.sim },
        geometry: { type: "Point", coordinates: [v.lon, v.lat] },
      }))),
    );
  }, [vehicles, mapReady]);

  // HTML markers for things that need attention: stopped vehicles, crashes, fog-wall labels.
  useEffect(() => {
    const m = map.current;
    if (!m || !corridor) return;
    const want = new Map<string, { lngLat: [number, number]; cls: string; label: string; title: string }>();
    for (const h of Object.values(state.stopped)) {
      want.set(`stop:${h.hazardId}`, {
        lngLat: [h.lon, h.lat], cls: "mk mk-stop", label: `Stopped, ${km(h.chainageM)}`,
        title: `Vehicle stopped at ${km(h.chainageM)} ${towards(h.dir)}`,
      });
    }
    for (const b of Object.values(state.braking)) {
      want.set(`brake:${b.hazardId}`, {
        lngLat: [b.lon, b.lat], cls: b.level === "strong" ? "mk mk-brake mk-brake-strong" : "mk mk-brake",
        label: `Braking hard, ${km(b.chainageM)}`,
        title: `Hard braking at ${km(b.chainageM)} ${towards(b.dir)}: traffic up to 300 m behind warned`,
      });
    }
    for (const c of Object.values(state.crashes)) {
      const label =
        c.status === "asking" ? "Possible crash: asking driver" :
        c.status === "driver_ok" ? "Driver is OK" : "Help notified";
      want.set(`crash:${c.crashId}`, {
        lngLat: [c.lon, c.lat], cls: `mk mk-crash mk-${c.status}`, label,
        title: c.notified?.length ? `${label}: ${c.notified.join(", ")}` : label,
      });
    }
    for (const w of Object.values(state.walls)) {
      const mid = fromChainage(corridor, (w.chainageStartM + w.chainageEndM) / 2);
      want.set(`wall:${w.wallId}`, {
        lngLat: mid, cls: "mk mk-wall", label: `Fog wall, slow to ${w.suggestedKmh}`,
        title: `Fog wall ${km(w.chainageStartM)} to ${km(w.chainageEndM)} ${towards(w.dir)}, ${w.vehicleCount} vehicles slowed`,
      });
    }

    for (const [id, mk] of markers.current) {
      if (!want.has(id)) { mk.remove(); markers.current.delete(id); }
    }
    for (const [id, w] of want) {
      let mk = markers.current.get(id);
      if (!mk) {
        const outer = document.createElement("div");
        const node = document.createElement("div");
        node.innerHTML = `<span class="mk-dot"></span><span class="mk-label"></span>`;
        outer.appendChild(node);
        mk = new maplibregl.Marker({ element: outer, anchor: "left", offset: [-8, 0] }).setLngLat(w.lngLat).addTo(m);
        markers.current.set(id, mk);
      }
      // Style the inner element: maplibre positions the outer one with its own classes.
      const node = mk.getElement().firstElementChild as HTMLElement;
      node.className = w.cls;
      node.title = w.title;
      (node.querySelector(".mk-label") as HTMLElement).textContent = w.label;
      mk.setLngLat(w.lngLat);
    }
  }, [state.stopped, state.braking, state.crashes, state.walls, corridor, mapReady]);

  return <div ref={el} className="map" role="region" aria-label="Map of the Yamuna Expressway" />;
});
