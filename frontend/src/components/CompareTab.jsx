import { useState } from 'react';
import { api } from '../lib/api.js';

function savedOrigin() {
  try {
    return JSON.parse(localStorage.getItem('wanderai_origin') || 'null');
  } catch {
    return null;
  }
}

export default function CompareTab({ onPlanDestination }) {
  const [query, setQuery] = useState('');
  const [searchResults, setSearchResults] = useState([]);
  const [searching, setSearching] = useState(false);
  const [selected, setSelected] = useState([]);
  const [days, setDays] = useState(3);
  const [origin, setOrigin] = useState(savedOrigin());
  const [locating, setLocating] = useState(false);
  const [comparing, setComparing] = useState(false);
  const [results, setResults] = useState([]);
  const [error, setError] = useState('');

  async function search(event, queryOverride = null) {
    event?.preventDefault();
    const q = (queryOverride ?? query).trim();
    if (q.length < 2) return;
    setSearching(true);
    setError('');
    setSearchResults([]);
    try {
      const data = await api(`/copilot/geocode?q=${encodeURIComponent(q)}&limit=6`);
      const found = data.results || [];
      setSearchResults(found);
      if (found.length === 0) setError('No place found. Try "city, country".');
    } catch (err) {
      setError(err.message || 'Search failed.');
    } finally {
      setSearching(false);
    }
  }

  function addPlace(place) {
    if (
      selected.some(
        (p) => Math.abs(Number(p.lat) - Number(place.lat)) < 0.0001 &&
          Math.abs(Number(p.lon) - Number(place.lon)) < 0.0001,
      )
    ) {
      setError('That place is already in the comparison.');
      return;
    }
    if (selected.length >= 4) {
      setError('Compare up to 4 places at once.');
      return;
    }
    setSelected((prev) => [...prev, place]);
    setSearchResults([]);
    setQuery('');
    setError('');
  }

  async function locateMe() {
    if (!navigator.geolocation) {
      setError('Geolocation is not supported in this browser.');
      return;
    }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      async (position) => {
        const { latitude: lat, longitude: lon } = position.coords;
        let place = {
          name: 'Your location',
          display_name: `${lat.toFixed(3)}, ${lon.toFixed(3)}`,
          lat,
          lon,
        };
        try {
          const resolved = await api(`/copilot/reverse?lat=${lat}&lon=${lon}`);
          if (resolved) place = resolved;
        } catch {}
        setOrigin(place);
        try {
          localStorage.setItem('wanderai_origin', JSON.stringify(place));
        } catch {}
        setLocating(false);
      },
      (err) => {
        setLocating(false);
        setError(
          err.code === 1
            ? 'Location permission was denied. Allow location in the browser and try again.'
            : 'Could not determine your location.',
        );
      },
      { enableHighAccuracy: true, timeout: 20000, maximumAge: 60000 },
    );
  }

  async function compare() {
    if (selected.length < 1) {
      setError('Add at least one destination to compare.');
      return;
    }
    setComparing(true);
    setError('');
    setResults([]);
    try {
      const now = new Date();
      const payload = {
        places: selected.map((p) => ({
          name: p.name,
          display_name: p.display_name,
          lat: p.lat,
          lon: p.lon,
          country: p.country,
          country_code: p.country_code,
          type: p.type,
        })),
        days: Number(days) || 3,
        local_hour: now.getHours(),
        local_weekday: (now.getDay() + 6) % 7,
      };
      if (origin) payload.origin = { name: origin.name, lat: origin.lat, lon: origin.lon };
      const data = await api('/copilot/compare', { method: 'POST', body: payload });
      setResults(data.results || []);
      if (!data.results?.length) setError('Could not compare these places. Try another one.');
    } catch (err) {
      setError(err.message || 'Comparison failed.');
    } finally {
      setComparing(false);
    }
  }

  return (
    <div className="compare-tab">
      <section className="glass compare-head fade-up">
        <div>
          <div className="eyebrow">DESTINATION LAB</div>
          <h1>Compare real places, weather & road access</h1>
          <p className="muted">
            Search real places from OpenStreetMap, then compare live weather, how many restaurants and attractions
            each has, and the drive from your live location. Traffic is an estimate, not live congestion.
          </p>
        </div>
      </section>

      <section className="glass compare-controls fade-up delay-1">
        <form className="place-search" onSubmit={search}>
          <div className="search-field">
            <span className="search-icon">⌕</span>
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search a city or region to compare (e.g. Lisbon, Portugal)"
              aria-label="Search destination to compare"
            />
          </div>
          <button className="btn-primary" type="submit" disabled={searching || query.trim().length < 2}>
            {searching ? 'Searching…' : 'Search places'}
          </button>
        </form>

        {searchResults.length > 0 && (
          <div className="search-results">
            {searchResults.map((place) => (
              <button
                type="button"
                key={`${place.lat}-${place.lon}-${place.display_name}`}
                className="search-result"
                onClick={() => addPlace(place)}
              >
                <span className="search-result-icon">📍</span>
                <span>
                  <strong>{place.name}</strong>
                  <small>{place.display_name}</small>
                </span>
                <span className="plus-badge">+ Add</span>
              </button>
            ))}
          </div>
        )}

        <div className="compare-options">
          <div className="selected-places">
            {selected.map((place) => (
              <span className="selected-chip" key={`${place.lat}-${place.lon}`}>
                📍 {place.name}
                <button
                  type="button"
                  aria-label={`Remove ${place.name}`}
                  onClick={() =>
                    setSelected((prev) =>
                      prev.filter(
                        (p) =>
                          !(
                            Math.abs(Number(p.lat) - Number(place.lat)) < 0.0001 &&
                            Math.abs(Number(p.lon) - Number(place.lon)) < 0.0001
                          ),
                      ),
                    )
                  }
                >
                  ×
                </button>
              </span>
            ))}
            {selected.length === 0 && (
              <span className="muted small">Add 1–4 destinations above.</span>
            )}
          </div>
          <div className="compare-form-row">
            <label className="days-field">
              <span>Trip length</span>
              <input
                type="number"
                min="1"
                max="7"
                value={days}
                onChange={(event) => setDays(event.target.value)}
              />
              <span>days</span>
            </label>
            <div className="compare-origin">
              {origin ? (
                <span className="origin-chip">
                  ◎ From {origin.name}
                  <button type="button" onClick={() => setOrigin(null)} aria-label="Remove origin">×</button>
                </span>
              ) : (
                <span className="muted small">No live location set — drive time won't be shown.</span>
              )}
              <button type="button" className="btn-soft" onClick={locateMe} disabled={locating}>
                {locating ? 'Locating…' : '◎ Use my live location'}
              </button>
            </div>
            <button
              type="button"
              className="btn-primary compare-btn"
              onClick={compare}
              disabled={comparing || selected.length === 0}
            >
              {comparing ? (
                <>
                  <span className="mini-spinner" /> Checking weather, places & routes…
                </>
              ) : (
                'Compare destinations'
              )}
            </button>
          </div>
        </div>
        {error && <div className="inline-error">{error}</div>}
      </section>

      {comparing && (
        <section className="glass compare-loading fade-up">
          <div className="orb-loader"><span /></div>
          <div>
            <h3>Checking the real world for each destination…</h3>
            <p className="muted">Open-Meteo weather · OpenStreetMap restaurants & attractions · OSRM routes</p>
          </div>
        </section>
      )}

      {!comparing && results.length === 0 && (
        <section className="glass compare-intro fade-up delay-2">
          <div className="eyebrow">HOW IT WORKS</div>
          <h2>Compare smarter before you commit</h2>
          <div className="compare-intro-grid">
            <div className="compare-intro-card">
              <span>01 · SEARCH</span>
              <h3>Add 1–4 real places</h3>
              <p>Every destination is geocoded through OpenStreetMap, so you compare real cities and regions.</p>
            </div>
            <div className="compare-intro-card">
              <span>02 · CHECK</span>
              <h3>Live weather, real places</h3>
              <p>Open-Meteo supplies the forecast; Overpass counts restaurants and attractions nearby.</p>
            </div>
            <div className="compare-intro-card">
              <span>03 · DECIDE</span>
              <h3>See the tradeoffs</h3>
              <p>Review road access from your location, then open the winner directly in the trip planner.</p>
            </div>
          </div>
          <div className="compare-suggest">
            <span>Popular comparisons:</span>
            {['Kyoto, Japan', 'Lisbon, Portugal', 'Paris, France'].map((city) => (
              <button
                type="button"
                key={city}
                onClick={() => {
                  setQuery(city);
                  search(null, city);
                }}
              >
                {city}
              </button>
            ))}
          </div>
        </section>
      )}

      {results.length > 0 && (
        <>
          <div className="results-head fade-up">
            <div>
              <div className="eyebrow">COMPARISON RESULTS</div>
              <h2>{results.length} destinations compared</h2>
            </div>
            <p className="muted small">
              Scores are heuristic: weather comfort 35% · things to do 45% · road access 20%. Always use official sources for decisions.
            </p>
          </div>
          <div className="compare-grid">
            {results.map((result, index) => {
              const cur = result.current_weather;
              const route = result.route;
              const scores = result.scores || {};
              const overall = scores.overall ?? 0;
              return (
                <article
                  className={`glass compare-card fade-up ${index === 0 ? 'top-choice' : ''}`}
                  key={`${result.lat}-${result.lon}`}
                  style={{ animationDelay: `${80 + index * 90}ms` }}
                >
                  {index === 0 && <div className="top-ribbon">TOP MATCH</div>}
                  <header className="compare-card-head">
                    <div>
                      <span className="rank">#{index + 1}</span>
                      <h3>{result.name}</h3>
                      <p className="muted small">{result.display_name}</p>
                    </div>
                    <div
                      className="score-ring"
                      style={{ '--score': `${Math.max(0, Math.min(100, overall)) * 3.6}deg` }}
                    >
                      <span>{scores.overall ?? '–'}</span>
                      <small>match</small>
                    </div>
                  </header>

                  <div className="compare-weather">
                    <span className="compare-weather-icon">{cur?.icon || '🌡'}</span>
                    <div>
                      <strong>{cur?.temp_c != null ? `${Math.round(cur.temp_c)}°C` : 'Weather n/a'}</strong>
                      <small>
                        {cur?.condition || 'Unavailable'}
                        {scores.rain_probability_pct != null
                          ? ` · rain chance ${Math.round(scores.rain_probability_pct)}%`
                          : ''}
                      </small>
                    </div>
                  </div>

                  <div className="metric-bars">
                    <div className="metric-row">
                      <span>Weather comfort</span>
                      <div className="bar"><div style={{ width: `${scores.weather ?? 0}%` }} /></div>
                      <strong>{scores.weather ?? '–'}</strong>
                    </div>
                    <div className="metric-row">
                      <span>Things to do</span>
                      <div className="bar"><div style={{ width: `${scores.things_to_do ?? 0}%` }} /></div>
                      <strong>{scores.things_to_do ?? '–'}</strong>
                    </div>
                    <div className="metric-row">
                      <span>Road access</span>
                      <div className="bar"><div style={{ width: `${scores.accessibility ?? 0}%` }} /></div>
                      <strong>{scores.accessibility ?? '–'}</strong>
                    </div>
                  </div>

                  <div className="compare-stats">
                    <div>
                      <span>🍽 Restaurants</span>
                      <strong>{result.places?.food_count ?? 0}</strong>
                    </div>
                    <div>
                      <span>🏛 Attractions</span>
                      <strong>{result.places?.attractions_count ?? 0}</strong>
                    </div>
                    <div>
                      <span>🚗 Drive</span>
                      <strong>{route ? `${route.distance_km} km · ${route.duration_min} min` : 'Add location'}</strong>
                    </div>
                  </div>
                  {route?.traffic && (
                    <div className="compare-traffic">
                      <span className={`traffic-chip traffic-${route.traffic.level}`}>{route.traffic.label}</span>
                      <small>Estimated traffic, not live congestion</small>
                    </div>
                  )}

                  {(result.places?.top_attractions?.length > 0 || result.places?.top_restaurants?.length > 0) && (
                    <div className="compare-places">
                      {result.places.top_attractions?.length > 0 && (
                        <p><strong>See:</strong> {result.places.top_attractions.slice(0, 3).map((p) => p.name).join(' · ')}</p>
                      )}
                      {result.places.top_restaurants?.length > 0 && (
                        <p><strong>Eat:</strong> {result.places.top_restaurants.slice(0, 3).map((p) => p.name).join(' · ')}</p>
                      )}
                    </div>
                  )}

                  <div className="compare-card-actions">
                    <button
                      type="button"
                      className="btn-primary"
                      onClick={() =>
                        onPlanDestination?.({
                          name: result.name,
                          display_name: result.display_name,
                          lat: result.lat,
                          lon: result.lon,
                          country: result.country,
                        })
                      }
                    >
                      Plan this trip →
                    </button>
                    <a
                      className="btn-soft"
                      href={`https://www.google.com/maps/search/?api=1&query=${result.lat},${result.lon}`}
                      target="_blank"
                      rel="noreferrer"
                    >
                      Google Maps ↗
                    </a>
                  </div>
                </article>
              );
            })}
          </div>
          <p className="compare-footnote muted small">
            Weather: Open-Meteo · Places: OpenStreetMap contributors / Overpass · Routes: OSRM. Data is live/current when fetched; restaurant counts are within ~3 km of the city centre.
          </p>
        </>
      )}
    </div>
  );
}
