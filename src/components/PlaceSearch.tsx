"use client";

import { LoaderCircle, Search } from "lucide-react";
import { useEffect, useState } from "react";
import { PlaceSearchResult, searchPlaces } from "../lib/geocoding";
import { PlannerLocation } from "../lib/types";

interface PlaceSearchProps {
  onSelect: (location: PlannerLocation) => void;
}

export function PlaceSearch({ onSelect }: PlaceSearchProps) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<PlaceSearchResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const search = query.trim();
    if (search.length < 2) {
      setResults([]);
      setLoading(false);
      setError("");
      return;
    }

    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      setLoading(true);
      setError("");
      searchPlaces(search, controller.signal)
        .then(setResults)
        .catch((reason: unknown) => {
          if ((reason as { name?: string }).name !== "AbortError") {
            setResults([]);
            setError("Place search is temporarily unavailable.");
          }
        })
        .finally(() => setLoading(false));
    }, 250);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [query]);

  return (
    <div className="place-search">
      <label htmlFor="place-search"><span><Search size={15} /> Search any place</span></label>
      <div className="place-search-input">
        <input id="place-search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="e.g. Yosemite Valley or Atacama" autoComplete="off" />
        {loading && <LoaderCircle className="place-search-spinner" size={15} />}
      </div>
      <small className="place-search-attribution">Place results: Open-Meteo / GeoNames</small>
      {(results.length > 0 || error) && <div className="place-results" role="listbox" aria-label="Place search results">
        {results.map((result) => <button key={result.id} type="button" role="option" aria-selected="false" onClick={() => { onSelect(result); setQuery(""); setResults([]); }}><span><strong>{result.name}</strong><small>{result.region || "Coordinates"} · {result.timezone}</small></span><em>{result.latitude.toFixed(2)}°, {result.longitude.toFixed(2)}°</em></button>)}
        {error && <p>{error}</p>}
      </div>}
    </div>
  );
}
