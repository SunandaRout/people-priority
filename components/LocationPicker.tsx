"use client";

import { useEffect, useRef, useState } from "react";

export type PickedMapLocation = {
  latitude: number;
  longitude: number;
  accuracy: number | null;
  displayName: string;
  village: string;
  postcode: string;
};

type Props = {
  onSelect: (location: PickedMapLocation) => void;
  initialPosition?: { latitude: number; longitude: number } | null;
};

declare global {
  interface Window {
    L?: any;
  }
}

const LEAFLET_CSS = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.css";
const LEAFLET_JS = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.js";

function loadLeaflet(): Promise<any> {
  if (typeof window === "undefined") return Promise.reject(new Error("Map is only available in a browser."));
  if (window.L) return Promise.resolve(window.L);

  return new Promise((resolve, reject) => {
    if (!document.querySelector('link[data-leaflet="true"]')) {
      const link = document.createElement("link");
      link.rel = "stylesheet";
      link.href = LEAFLET_CSS;
      link.dataset.leaflet = "true";
      document.head.appendChild(link);
    }

    const existing = document.querySelector<HTMLScriptElement>('script[data-leaflet="true"]');
    if (existing) {
      existing.addEventListener("load", () => resolve(window.L));
      existing.addEventListener("error", () => reject(new Error("Could not load map library.")));
      if (window.L) resolve(window.L);
      return;
    }

    const script = document.createElement("script");
    script.src = LEAFLET_JS;
    script.async = true;
    script.dataset.leaflet = "true";
    script.onload = () => window.L ? resolve(window.L) : reject(new Error("Map library did not initialize."));
    script.onerror = () => reject(new Error("Could not load map library. Check your internet connection."));
    document.body.appendChild(script);
  });
}

export default function LocationPicker({ onSelect, initialPosition }: Props) {
  const mapElement = useRef<HTMLDivElement>(null);
  const mapRef = useRef<any>(null);
  const markerRef = useRef<any>(null);
  const onSelectRef = useRef(onSelect);
  const [status, setStatus] = useState("Tap the map or drag the pin to mark the exact spot.");
  const [loadingAddress, setLoadingAddress] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => { onSelectRef.current = onSelect; }, [onSelect]);

  useEffect(() => {
    let disposed = false;
    let map: any;

    loadLeaflet().then((L) => {
      if (disposed || !mapElement.current) return;
      const start = initialPosition
        ? [initialPosition.latitude, initialPosition.longitude]
        : [20.5937, 78.9629];

      map = L.map(mapElement.current, { scrollWheelZoom: true }).setView(start, initialPosition ? 16 : 5);
      mapRef.current = map;
      L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
        maxZoom: 19,
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a> contributors',
      }).addTo(map);

      const choose = async (latlng: any, accuracy: number | null = null) => {
        if (!markerRef.current) {
          markerRef.current = L.marker(latlng, { draggable: true }).addTo(map);
          markerRef.current.on("dragend", () => choose(markerRef.current.getLatLng()));
        } else {
          markerRef.current.setLatLng(latlng);
        }

        setError("");
        setLoadingAddress(true);
        setStatus("Finding nearby village, road and PIN code…");
        try {
          const params = new URLSearchParams({
            format: "jsonv2",
            lat: String(latlng.lat),
            lon: String(latlng.lng),
            addressdetails: "1",
            "accept-language": "en",
          });
          const response = await fetch("https://nominatim.openstreetmap.org/reverse?" + params.toString(), {
            headers: { Accept: "application/json" },
          });
          if (!response.ok) throw new Error("Address lookup is temporarily unavailable.");
          const data = await response.json();
          const address = data.address || {};
          const village = address.village || address.hamlet || address.suburb || address.town || address.city_district || address.city || "";
          const displayName = data.display_name || "Unnamed road / map pin location";
          const postcode = String(address.postcode || "").match(/\b\d{6}\b/)?.[0] || "";

          onSelectRef.current({
            latitude: Number(latlng.lat.toFixed(7)),
            longitude: Number(latlng.lng.toFixed(7)),
            accuracy,
            displayName,
            village,
            postcode,
          });
          setStatus("Pin selected. " + (village ? village + " • " : "") + (postcode ? "PIN " + postcode : "No PIN found — enter it manually."));
        } catch (e) {
          onSelectRef.current({
            latitude: Number(latlng.lat.toFixed(7)),
            longitude: Number(latlng.lng.toFixed(7)),
            accuracy,
            displayName: "Unnamed road / manually selected map location",
            village: "",
            postcode: "",
          });
          setStatus("GPS pin saved. Address details could not be found; you can enter village and PIN manually.");
          setError(e instanceof Error ? e.message : "Address lookup failed.");
        } finally {
          setLoadingAddress(false);
        }
      };

      map.on("click", (event: any) => choose(event.latlng));
      (map as any).__chooseLocation = choose;
      if (initialPosition) choose({ lat: initialPosition.latitude, lng: initialPosition.longitude });
      setTimeout(() => map.invalidateSize(), 100);
    }).catch((e) => setError(e instanceof Error ? e.message : "Map could not be loaded."));

    return () => {
      disposed = true;
      if (map) map.remove();
      mapRef.current = null;
      markerRef.current = null;
    };
  }, []);

  const useMyLocation = () => {
    if (!navigator.geolocation) {
      setError("This browser does not support GPS location.");
      return;
    }
    setError("");
    setStatus("Getting your current GPS position…");
    navigator.geolocation.getCurrentPosition(
      (position) => {
        const map = mapRef.current;
        if (!map) return;
        const point = { lat: position.coords.latitude, lng: position.coords.longitude };
        map.setView(point, 18);
        map.__chooseLocation?.(point, Math.round(position.coords.accuracy));
      },
      () => setError("Could not access GPS. Allow location permission or tap the map manually."),
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 }
    );
  };

  return (
    <div className="mt-4 overflow-hidden rounded-2xl border border-[#d5ded6] bg-white">
      <div className="flex flex-col gap-3 bg-[#f5faf5] p-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <p className="text-sm font-bold text-[#142747]">🗺️ Select exact location on map</p>
          <p className="mt-1 text-xs text-[#64748b]">Tap anywhere, including unnamed roads, or drag the pin.</p>
        </div>
        <button type="button" onClick={useMyLocation} className="rounded-xl bg-[#142747] px-4 py-2.5 text-xs font-bold text-white">
          ◎ Use my current location
        </button>
      </div>
      <div ref={mapElement} className="h-[340px] w-full bg-[#edf2f7]" role="application" aria-label="Interactive map location picker" />
      <div className="p-4">
        <p aria-live="polite" className="text-xs font-medium text-[#2563eb]">{loadingAddress ? "⏳ " : "📍 "}{status}</p>
        {error && <p className="mt-2 text-xs text-amber-700">{error}</p>}
        <p className="mt-2 text-[11px] leading-5 text-[#8290a5]">Map data © OpenStreetMap contributors. Address lookup may not contain every rural road; the exact GPS coordinates are retained even when a road or village name is missing.</p>
      </div>
    </div>
  );
}
