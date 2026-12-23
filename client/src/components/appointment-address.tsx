import { useEffect, useState } from "react";
import { useGoogleMaps } from "@/lib/use-google-maps";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";

export type AppointmentPlace = { address: string; placeId: string };

async function addresses(input: string): Promise<AppointmentPlace[]> {
  const places = google.maps.places;
  const bias = { north: 51.35, south: 50.65, east: -113.6, west: -114.7 };
  try {
    const { suggestions } =
      await places.AutocompleteSuggestion.fetchAutocompleteSuggestions({
        input,
        locationBias: bias,
        includedRegionCodes: ["ca"],
        includedPrimaryTypes: ["street_address", "premise", "subpremise"],
      });
    return suggestions.flatMap(({ placePrediction: p }) =>
      p ? [{ placeId: p.placeId, address: p.text.toString() }] : [],
    );
  } catch {
    // Some existing Maps projects have only the original Places service enabled.
    const { predictions } =
      await new places.AutocompleteService().getPlacePredictions({
        input,
        locationBias: bias,
        componentRestrictions: { country: "ca" },
        types: ["address"],
      });
    return predictions.map((p) => ({
      placeId: p.place_id,
      address: p.description,
    }));
  }
}

// Keep suggestions inside the dialog's focus trap and scrolling area.
export function AppointmentAddress({
  place,
  onPick,
}: {
  place: AppointmentPlace | null;
  onPick: (p: AppointmentPlace | null) => void;
}) {
  const { ready, error } = useGoogleMaps();
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<AppointmentPlace[]>([]);
  const [status, setStatus] = useState("");
  useEffect(() => {
    const input = query.trim();
    if (!ready || place || input.length < 3) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const rows = await addresses(input);
        if (cancelled) return;
        setResults(rows);
        setStatus(
          rows.length ? "" : "No matching addresses. Try adding the city.",
        );
      } catch {
        if (!cancelled)
          setStatus("Google Maps couldn't load suggestions. Try again.");
      }
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query, ready, place]);
  return (
    <div className="space-y-2">
      <label
        htmlFor="appointment-address"
        className="eyebrow text-muted-foreground"
      >
        Property address · Google Maps
      </label>
      {place ? (
        <div className="rounded border p-3 flex items-center justify-between gap-2 text-sm">
          <a
            className="underline"
            target="_blank"
            rel="noreferrer"
            href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(place.address)}&query_place_id=${encodeURIComponent(place.placeId)}`}
          >
            {place.address}
          </a>
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              setQuery("");
              setResults([]);
              setStatus("");
              onPick(null);
            }}
          >
            Change
          </Button>
        </div>
      ) : (
        <>
          <Input
            id="appointment-address"
            data-testid="appointment-address"
            autoComplete="off"
            value={query}
            placeholder="Start typing a street address…"
            onChange={(e) => {
              setQuery(e.target.value);
              setResults([]);
              setStatus(
                e.target.value.trim().length >= 3
                  ? "Searching Google Maps…"
                  : "",
              );
            }}
          />
          <p role="status" className="text-xs text-muted-foreground">
            {error ||
              (!ready
                ? "Loading Google Maps…"
                : status ||
                  "Select an address from Google Maps. No MLS number required.")}
          </p>
          {results.length > 0 && (
            <div className="divide-y rounded border">
              {results.map((p) => (
                <button
                  key={p.placeId}
                  type="button"
                  onClick={() => onPick(p)}
                  className="block w-full p-3 text-sm text-left hover:bg-muted focus:bg-muted"
                >
                  {p.address}
                </button>
              ))}
              <p className="px-3 py-2 text-xs text-muted-foreground">
                Google Maps
              </p>
            </div>
          )}
        </>
      )}
    </div>
  );
}
