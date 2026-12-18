// The centre and radius of a "homes within N km of here" market report.
//
// Search an address, MLS® number or community from the feed, or click the map
// to drop the centre anywhere; the circle shows what the report will cover.

import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Circle, CircleMarker, MapContainer, useMap, useMapEvents } from "react-leaflet";
import "leaflet/dist/leaflet.css";
import { ClientOnly } from "@/components/client-only";
import { RiversBasemap } from "@/components/rivers-map";
import { Input } from "@/components/ui/input";
import { MapPin, Building2 } from "lucide-react";

export interface Centre {
  lat: number;
  lng: number;
  label: string;
  city: string | null;
}

interface Place {
  kind: "address" | "community";
  label: string;
  lat: number;
  lng: number;
  city: string | null;
  subdivision: string | null;
}

const CALGARY = { lat: 51.0447, lng: -114.0719 };

function ClickToMove({ onPick }: { onPick: (lat: number, lng: number) => void }) {
  useMapEvents({ click: (e) => onPick(e.latlng.lat, e.latlng.lng) });
  return null;
}

/** Keep the whole circle in view as the centre or radius changes. */
function FitCircle({ centre, km }: { centre: Centre | null; km: number }) {
  const map = useMap();
  useEffect(() => {
    if (!centre) return;
    const dLat = km / 111;
    const dLng = km / (111.32 * Math.cos((centre.lat * Math.PI) / 180));
    map.fitBounds(
      [
        [centre.lat - dLat, centre.lng - dLng],
        [centre.lat + dLat, centre.lng + dLng],
      ],
      { padding: [16, 16] },
    );
  }, [map, centre?.lat, centre?.lng, km]);
  return null;
}

export function RadiusPicker({
  centre,
  km,
  onCentre,
  onKm,
}: {
  centre: Centre | null;
  km: number;
  onCentre: (c: Centre) => void;
  onKm: (km: number) => void;
}) {
  const [q, setQ] = useState("");
  const places = useQuery<{ places: Place[] }>({
    queryKey: [`/api/admin/market/places?q=${encodeURIComponent(q.trim())}`],
    enabled: q.trim().length >= 2,
  });

  return (
    <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
      <div className="space-y-3">
        <div>
          <label className="eyebrow text-muted-foreground block mb-1.5">
            Centre {centre ? `· ${centre.label}` : ""}
          </label>
          <Input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search an address, MLS® number or community…"
            className="h-10"
            data-testid="input-centre-search"
          />
          {q.trim().length >= 2 && (
            <div className="mt-1 max-h-52 overflow-y-auto rounded-sm border border-border bg-background text-[13px]">
              {(places.data?.places ?? []).length === 0 && (
                <div className="px-3 py-2 text-muted-foreground">{places.isLoading ? "Searching…" : "Nothing with map coordinates matches. Click the map instead."}</div>
              )}
              {(places.data?.places ?? []).map((p) => (
                <button
                  key={`${p.kind}|${p.label}|${p.lat}`}
                  type="button"
                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-secondary"
                  onClick={() => {
                    onCentre({ lat: p.lat, lng: p.lng, label: p.label, city: p.city });
                    setQ("");
                  }}
                >
                  {p.kind === "community" ? <Building2 className="w-3.5 h-3.5 text-muted-foreground" /> : <MapPin className="w-3.5 h-3.5 text-muted-foreground" />}
                  <span>{p.label}</span>
                  <span className="ml-auto text-[11px] text-muted-foreground">
                    {p.kind === "community" ? "community centre" : p.subdivision ?? p.city ?? ""}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
        <div>
          <label className="eyebrow text-muted-foreground block mb-1.5">Radius · {km} km</label>
          <div className="flex items-center gap-3">
            <input
              type="range"
              min={0.5}
              max={10}
              step={0.5}
              value={km}
              onChange={(e) => onKm(Number(e.target.value))}
              className="flex-1 accent-[#D4AF37]"
              data-testid="input-radius-range"
            />
            <Input
              type="number"
              min={0.1}
              max={50}
              step={0.1}
              value={km}
              onChange={(e) => onKm(Math.max(0.1, Math.min(50, Number(e.target.value) || 0.1)))}
              className="h-9 w-20"
              data-testid="input-radius-km"
            />
          </div>
        </div>
        <p className="text-xs text-muted-foreground">Click the map to move the centre to any spot.</p>
      </div>
      <div className="h-64 overflow-hidden rounded-sm border border-border" data-testid="map-radius">
        <ClientOnly>
          <MapContainer center={centre ?? CALGARY} zoom={11} scrollWheelZoom={false} className="h-full w-full">
            <RiversBasemap />
            <ClickToMove
              onPick={(lat, lng) =>
                onCentre({ lat: Math.round(lat * 1e6) / 1e6, lng: Math.round(lng * 1e6) / 1e6, label: `${lat.toFixed(4)}, ${lng.toFixed(4)}`, city: centre?.city ?? "Calgary" })
              }
            />
            {centre && (
              <>
                <Circle center={centre} radius={km * 1000} pathOptions={{ color: "#0A0A0A", weight: 2, fillColor: "#D4AF37", fillOpacity: 0.12, dashArray: "6 5" }} />
                <CircleMarker center={centre} radius={6} pathOptions={{ color: "#FFFFFF", weight: 2, fillColor: "#0A0A0A", fillOpacity: 1 }} />
              </>
            )}
            <FitCircle centre={centre} km={km} />
          </MapContainer>
        </ClientOnly>
      </div>
    </div>
  );
}
