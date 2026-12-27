import { useMemo, useState } from 'react';
import { api } from '../lib/api.js';
import MapView from './MapView.jsx';

const MODE_META = {
  train: { label: 'Train', icon: '🚆', color: '#5de4ff' },
  bus: { label: 'Bus / coach', icon: '🚌', color: '#ffd166' },
  flight: { label: 'Flight', icon: '✈️', color: '#ae9bff' },
  car: { label: 'Car', icon: '🚗', color: '#4ef0c0' },
};

const LEG_ICON = {
  WALK: '🚶',
  BIKE: '🚲',
  BUS: '🚌',
  COACH: '🚌',
  TROLLEYBUS: '🚌',
  TRAM: '🚋',
  SUBWAY: '🚇',
  METRO: '🚇',
  HIGHSPEED_RAIL: '🚄',
  LONG_DISTANCE: '🚆',
  REGIONAL_RAIL: '🚆',
  RAIL: '🚆',
  NIGHT_RAIL: '🚆',
  SUBURBAN: '🚆',
  FUNICULAR: '🚞',
  FERRY: '⛴️',
};

function savedOrigin() {
  try {
    return JSON.parse(localStorage.getItem('wanderai_origin') || 'null');
  } catch {
    return null;
  }
}

function pad(n) {
  return String(n).padStart(2, '0');
}

function defaultDeparture() {
  const d = new Date(Date.now() + 60 * 60 * 1000);
  d.setMinutes(0, 0, 0);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function fmtDuration(min) {
  if (min == null) return '—';
  const rounded = Math.round(Number(min));
  if (rounded < 60) return `${rounded} min`;
  const h = Math.floor(rounded / 60);
  const m = rounded % 60;
  return m ? `${h}h ${m}m` : `${h}h`;
}

function fmtTime(iso) {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

function greatCircleArc(origin, destination, points = 64) {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const toDeg = (rad) => (rad * 180) / Math.PI;
  const lat1 = toRad(Number(origin.lat));
  const lon1 = toRad(Number(origin.lon));
  const lat2 = toRad(Number(destination.lat));
  const lon2 = toRad(Number(destination.lon));
  const d = 2 * Math.asin(
    Math.sqrt(
      Math.sin((lat2 - lat1) / 2) ** 2 +
        Math.cos(lat1) * Math.cos(lat2) * Math.sin((lon2 - lon1) / 2) ** 2,
    ),
  );
  if (!d) return { type: 'LineString', coordinates: [[Number(origin.lon), Number(origin.lat)]] };
  const coords = [];
  for (let i = 0; i <= points; i += 1) {
    const f = i / points;
    const a = Math.sin((1 - f) * d) / Math.sin(d);
    const b = Math.sin(f * d) / Math.sin(d);
    const x = a * Math.cos(lat1) * Math.cos(lon1) + b * Math.cos(lat2) * Math.cos(lon2);
    const y = a * Math.cos(lat1) * Math.sin(lon1) + b * Math.cos(lat2) * Math.sin(lon2);
    const z = a * Math.sin(lat1) + b * Math.sin(lat2);
    coords.push([toDeg(Math.atan2(y, x)), toDeg(Math.atan2(z, Math.sqrt(x * x + y * y)))]);
  }
  return { type: 'LineString', coordinates: coords };
}

export default function JourneyTab() {
  const [origin, setOrigin] = useState(savedOrigin());
  const [destination, setDestination] = useState(null);
  const [originQuery, setOriginQuery] = useState(origin?.name || '');
  const [destQuery, setDestQuery] = useState('');
  const [searchField, setSearchField] = useState('');
  const [searchResults, setSearchResults] = useState([]);
  const [searching, setSearching] = useState(false);
  const [departAt, setDepartAt] = useState(defaultDeparture());
  const [result, setResult] = useState(null);
  const [selectedMode, setSelectedMode] = useState('train');
  const [planning, setPlanning] = useState(false);
  const [locating, setLocating] = useState(false);
  const [error, setError] = useState('');
  const [playKey, setPlayKey] = useState(0);

  async function searchPlace(field) {
    const query = (field === 'origin' ? originQuery : destQuery).trim();
    if (query.length < 2) return;
    setSearching(true);
    setSearchField(field);
    setSearchResults([]);
    setError('');
    try {
      const data = await api(`/copilot/geocode?q=${encodeURIComponent(query)}&limit=6`);
      setSearchResults(data.results || []);
      if (!data.results?.length) setError('No place found. Try "city, country".');
    } catch (err) {
      setError(err.message || 'Location search failed.');
    } finally {
      setSearching(false);
    }
  }

  function selectPlace(place) {
    if (searchField === 'origin') {
      setOrigin(place);
      setOriginQuery(place.name || place.display_name);
    } else {
      setDestination(place);
      setDestQuery(place.name || place.display_name);
    }
    setSearchResults([]);
    setSearchField('');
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
        let place = { name: 'Your location', display_name: `${lat.toFixed(3)}, ${lon.toFixed(3)}`, lat, lon };
        try {
          const resolved = await api(`/copilot/reverse?lat=${lat}&lon=${lon}`);
          if (resolved) place = resolved;
        } catch {}
        setOrigin(place);
        setOriginQuery(place.name || place.display_name);
        try {
          localStorage.setItem('wanderai_origin', JSON.stringify(place));
        } catch {}
        setLocating(false);
      },
      (err) => {
        setLocating(false);
        setError(err.code === 1 ? 'Location permission was denied.' : 'Could not get your live location.');
      },
      { enableHighAccuracy: true, timeout: 20000, maximumAge: 60000 },
    );
  }

  async function findJourneys(event) {
    event?.preventDefault();
    if (!origin || !destination) {
      setError('Choose both an origin and a destination first.');
      return;
    }
    setPlanning(true);
    setError('');
    setResult(null);
    try {
      const now = new Date();
      const departIso = departAt ? new Date(departAt).toISOString() : undefined;
      const data = await api('/copilot/transport', {
        method: 'POST',
        body: {
          origin: {
            name: origin.name,
            display_name: origin.display_name,
            lat: origin.lat,
            lon: origin.lon,
            country: origin.country,
          },
          destination: {
            name: destination.name,
            display_name: destination.display_name,
            lat: destination.lat,
            lon: destination.lon,
            country: destination.country,
          },
          depart_at: departIso,
          local_hour: now.getHours(),
          local_weekday: (now.getDay() + 6) % 7,
        },
      });
      setResult(data);
      const firstReal = (data.options || []).find((o) => o.real_timetable) || data.options?.[0];
      setSelectedMode(firstReal?.mode || 'train');
      setPlayKey((k) => k + 1);
    } catch (err) {
      setError(err.message || 'Could not find journey options.');
    } finally {
      setPlanning(false);
    }
  }

  const options = result?.options || [];
  const selected = options.find((option) => option.mode === selectedMode) || options[0] || null;

  const mapGeometry = useMemo(() => {
    if (!selected || !origin || !destination) return null;
    if (selected.mode === 'flight') {
      return greatCircleArc(origin, destination);
    }
    return selected.geometry || null;
  }, [selected, origin, destination]);

  return (
    <div className="journey-tab">
      <section className="glass journey-hero fade-up">
        <div>
          <div className="eyebrow">MULTI-MODAL JOURNEY PLANNER</div>
          <h1>Trains, buses, flights & car — from source to destination</h1>
          <p className="muted">
            Compare real travel options with live public-transit timetables where available, real OpenStreetMap airports,
            road routing and search links for fares. Watch the animated dot travel along the route and replay it any time.
          </p>
        </div>
      </section>

      <section className="glass journey-form fade-up delay-1">
        <form onSubmit={findJourneys}>
          <div className="journey-fields">
            <div className="journey-field">
              <label htmlFor="journey-origin"><span className="step-badge">A</span> From · source</label>
              <div className="journey-input-row">
                <input
                  id="journey-origin"
                  value={originQuery}
                  onChange={(event) => {
                    setOriginQuery(event.target.value);
                    setOrigin(null);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      searchPlace('origin');
                    }
                  }}
                  placeholder="e.g. Berlin, Germany"
                />
                <button type="button" className="btn-soft" onClick={() => searchPlace('origin')} disabled={searching}>
                  ⌕
                </button>
              </div>
              {searchField === 'origin' && searchResults.length > 0 && (
                <div className="journey-suggestions">
                  {searchResults.map((place) => (
                    <button type="button" key={`${place.lat}-${place.lon}`} onClick={() => selectPlace(place)}>
                      <span>📍</span>
                      <span>
                        <strong>{place.name}</strong>
                        <small>{place.display_name}</small>
                      </span>
                    </button>
                  ))}
                </div>
              )}
              <button type="button" className="location-button" onClick={locateMe} disabled={locating}>
                {locating ? '◌ Locating…' : '◎ Use my live location as source'}
              </button>
            </div>

            <button
              type="button"
              className="swap-button"
              title="Swap source and destination"
              onClick={() => {
                if (!destination) return;
                const oldOrigin = origin;
                const oldOriginQuery = originQuery;
                setOrigin(destination);
                setOriginQuery(destination.name || destination.display_name);
                setDestination(oldOrigin);
                setDestQuery(oldOrigin ? oldOrigin.name || oldOrigin.display_name : oldOriginQuery);
                setSearchResults([]);
              }}
            >
              ⇄
            </button>

            <div className="journey-field">
              <label htmlFor="journey-destination"><span className="step-badge">B</span> To · destination</label>
              <div className="journey-input-row">
                <input
                  id="journey-destination"
                  value={destQuery}
                  onChange={(event) => {
                    setDestQuery(event.target.value);
                    setDestination(null);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      searchPlace('destination');
                    }
                  }}
                  placeholder="e.g. Munich, Germany"
                />
                <button
                  type="button"
                  className="btn-soft"
                  onClick={() => searchPlace('destination')}
                  disabled={searching}
                >
                  ⌕
                </button>
              </div>
              {searchField === 'destination' && searchResults.length > 0 && (
                <div className="journey-suggestions">
                  {searchResults.map((place) => (
                    <button type="button" key={`${place.lat}-${place.lon}`} onClick={() => selectPlace(place)}>
                      <span>📍</span>
                      <span>
                        <strong>{place.name}</strong>
                        <small>{place.display_name}</small>
                      </span>
                    </button>
                  ))}
                </div>
              )}
              {destination && <span className="picked-place">✓ {destination.display_name}</span>}
            </div>

            <div className="journey-field depart-field">
              <label htmlFor="journey-depart">Departure <span className="muted">(optional)</span></label>
              <input
                id="journey-depart"
                type="datetime-local"
                value={departAt}
                onChange={(event) => setDepartAt(event.target.value)}
              />
            </div>

            <button className="btn-primary journey-go" type="submit" disabled={planning || !origin || !destination}>
              {planning ? (
                <>
                  <span className="mini-spinner" /> Checking timetables, airports & roads…
                </>
              ) : (
                'Find journeys →'
              )}
            </button>
          </div>
        </form>
        {error && <div className="inline-error">{error}</div>}
      </section>

      {planning && (
        <section className="glass compare-loading fade-up">
          <div className="orb-loader"><span /></div>
          <div>
            <h3>Gathering real train & bus timetables, airports and road routes…</h3>
            <p className="muted">Transitous (GTFS) · OpenStreetMap airports · OSRM roads · OpenStreetMap places</p>
          </div>
        </section>
      )}

      {!planning && !result && (
        <section className="glass compare-intro fade-up delay-2">
          <div className="eyebrow">WHAT YOU GET</div>
          <h2>One search. Four ways to travel.</h2>
          <div className="journey-intro-grid">
            <div className="journey-intro-card">
              <div className="mode-glyph">🚆</div>
              <h3>Train</h3>
              <p>Real public-transit timetables from Transitous/GTFS where coverage exists, with legs and transfers.</p>
            </div>
            <div className="journey-intro-card">
              <div className="mode-glyph">🚌</div>
              <h3>Bus / coach</h3>
              <p>Real scheduled coach options when available; otherwise a clearly marked road-time estimate.</p>
            </div>
            <div className="journey-intro-card">
              <div className="mode-glyph">✈️</div>
              <h3>Flight</h3>
              <p>Real nearby airports with IATA codes, estimated block time and direct flight search links.</p>
            </div>
            <div className="journey-intro-card">
              <div className="mode-glyph">🚗</div>
              <h3>Car</h3>
              <p>Real OSRM road route and distance, plus an estimated traffic level for your departure time.</p>
            </div>
          </div>
          <div className="journey-filter-note">
            Fares and seat availability are not included. Each option includes direct search links so you can confirm current prices before booking.
          </div>
        </section>
      )}

      {result && (
        <div className="journey-grid">
          <div className="journey-options-column">
            <div className="journey-results-head fade-up">
              <div>
                <div className="eyebrow">JOURNEY OPTIONS</div>
                <h2>{result.origin.name} → {result.destination.name}</h2>
              </div>
              <div className="route-summary-pill">≈ {result.distance_km} km straight line</div>
            </div>

            <div className="journey-options">
              {options.map((option, index) => {
                const meta = MODE_META[option.mode] || { label: option.label, icon: '🧭' };
                const isSelected = selected?.mode === option.mode;
                return (
                  <article
                    key={option.mode}
                    className={`glass journey-option fade-up ${isSelected ? 'selected' : ''}`}
                    style={{ animationDelay: `${60 + index * 65}ms`, '--mode-color': meta.color }}
                  >
                    <button
                      type="button"
                      className="journey-option-select"
                      onClick={() => {
                        setSelectedMode(option.mode);
                        setPlayKey((k) => k + 1);
                      }}
                    >
                      <span className="journey-mode-icon">{option.icon || meta.icon}</span>
                      <span className="journey-option-main">
                        <span className="journey-option-title">
                          <strong>{option.label || meta.label}</strong>
                          {option.real_timetable ? (
                            <span className="data-badge live">REAL TIMETABLE</span>
                          ) : option.estimated ? (
                            <span className="data-badge estimate">ESTIMATE</span>
                          ) : (
                            <span className="data-badge real">REAL ROAD ROUTE</span>
                          )}
                          {option.mode === 'car' && option.traffic && (
                            <span className={`traffic-chip traffic-${option.traffic.level}`}>
                              {option.traffic.label}
                            </span>
                          )}
                        </span>
                        <span className="journey-option-summary">
                          {option.summary || 'Travel option'}
                          {option.departure ? ` · departs ${fmtTime(option.departure)}` : ''}
                          {option.arrival ? ` → arrives ${fmtTime(option.arrival)}` : ''}
                        </span>
                      </span>
                      <span className="journey-option-duration">
                        <strong>{fmtDuration(option.duration_min)}</strong>
                        <small>{option.transfers != null ? `${option.transfers} transfer${option.transfers === 1 ? '' : 's'}` : 'total journey'}</small>
                      </span>
                      <span className="journey-select-radio">{isSelected ? '●' : '○'}</span>
                    </button>

                    {option.note && <p className="journey-note">{option.note}</p>}
                    {option.co2_kg != null && (
                      <div className="journey-carbon">🌱 ≈ {option.co2_kg} kg CO₂ per passenger <span className="muted">· estimate</span></div>
                    )}

                    {isSelected && option.legs?.length > 0 && (
                      <div className="transit-legs">
                        {option.legs.map((leg, legIndex) => (
                          <div className="transit-leg" key={`${option.mode}-${legIndex}`}>
                            <span className="transit-leg-icon">{LEG_ICON[leg.mode] || '•'}</span>
                            <span className="transit-leg-time">
                              {fmtTime(leg.start_time)}
                              <small>{fmtDuration(leg.duration_min)}</small>
                            </span>
                            <span className="transit-leg-body">
                              <strong>{leg.route || leg.mode.replaceAll('_', ' ').toLowerCase()}{leg.headsign ? ` → ${leg.headsign}` : ''}</strong>
                              <small>{leg.from_name} → {leg.to_name}</small>
                              {leg.agency && <span className="transit-agency">{leg.agency}</span>}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}

                    {isSelected && option.mode === 'flight' && (option.origin_airports?.length > 0 || option.destination_airports?.length > 0) && (
                      <div className="airport-pair">
                        <div>
                          <span>Departure airport</span>
                          {option.origin_airports.slice(0, 2).map((airport) => (
                            <strong key={airport.iata}>{airport.iata} · {airport.name}</strong>
                          ))}
                        </div>
                        <span className="airport-arrow">✈</span>
                        <div>
                          <span>Arrival airport</span>
                          {option.destination_airports.slice(0, 2).map((airport) => (
                            <strong key={airport.iata}>{airport.iata} · {airport.name}</strong>
                          ))}
                        </div>
                      </div>
                    )}

                    <div className="journey-links">
                      {(option.links || []).map((link) => (
                        <a key={link.url} href={link.url} target="_blank" rel="noreferrer">
                          {link.label} ↗
                        </a>
                      ))}
                    </div>
                    <div className="journey-source">{option.source}</div>
                  </article>
                );
              })}
            </div>
            <p className="muted small journey-disclaimer">{result.note}</p>
          </div>

          <aside className="journey-map-column">
            <section className="glass journey-map-card fade-up delay-2">
              <div className="journey-map-head">
                <div>
                  <div className="eyebrow">ANIMATED ROUTE</div>
                  <h3>{selected ? `${selected.icon || ''} ${selected.label}` : 'Select an option'}</h3>
                </div>
                <button type="button" className="btn-soft" onClick={() => setPlayKey((k) => k + 1)}>
                  ▶ Replay animation
                </button>
              </div>
              <div className="journey-map-wrap">
                <MapView
                  origin={origin}
                  destination={destination}
                  geometry={mapGeometry}
                  playKey={playKey}
                />
              </div>
              <div className="journey-map-legend">
                <span><i className="legend-dot origin" /> Source</span>
                <span><i className="legend-dot destination" /> Destination</span>
                <span className="legend-moving"><i className="legend-dot moving" /> Animated journey</span>
              </div>
              {selected && (
                <div className="journey-selected-summary">
                  <span className="journey-selected-icon">{selected.icon}</span>
                  <div>
                    <strong>{selected.label} · {fmtDuration(selected.duration_min)}</strong>
                    <small>
                      {selected.real_timetable
                        ? 'Real timetable · no fare included'
                        : selected.estimated
                          ? 'Planning estimate · check links for live availability'
                          : 'Real road route · traffic estimate only'}
                    </small>
                  </div>
                </div>
              )}
            </section>

            <section className="glass journey-data-card fade-up delay-3">
              <div className="card-label">Where this data comes from</div>
              <ul className="data-source-list">
                <li><strong>Train & bus timetables</strong> Transitous / open GTFS feeds when coverage exists.</li>
                <li><strong>Flight planning</strong> Real airports from OpenStreetMap + distance/time estimate.</li>
                <li><strong>Road route</strong> OSRM on OpenStreetMap; traffic is an estimate, not live.</li>
                <li><strong>Fares & seats</strong> Not included — use the official search links on each option.</li>
              </ul>
            </section>
          </aside>
        </div>
      )}
    </div>
  );
}
