import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../lib/api.js';
import { mdToHtml, stripMarkdown } from '../lib/markdown.js';
import MapView from './MapView.jsx';

const WELCOME =
  "Hi! I'm your Travel Copilot. ✈️ Type a destination and I'll find the real place, check live weather, look up restaurants and attractions, then ask a few questions to build your plan.";

const SUGGESTIONS = ['Kyoto, Japan', 'Goa, India', 'Paris, France', 'Bali, Indonesia'];
const BUSY_LABELS = [
  'Reading your trip details…',
  'Searching real-world places…',
  'Checking live weather…',
  'Crunching numbers…',
  'Asking the local AI…',
];

const TRAVEL_MODES = {
  driving: 'driving',
  walking: 'walking',
  cycling: 'bicycling',
};

function savedOrigin() {
  try {
    return JSON.parse(localStorage.getItem('wanderai_origin') || 'null');
  } catch {
    return null;
  }
}

function safeRenderMarkdown(text) {
  return mdToHtml(text);
}

export default function AgentTab({ seed, onChecklistToken, onOpenChecklist }) {
  const initialOrigin = savedOrigin();
  const [state, setState] = useState(initialOrigin ? { origin: initialOrigin } : {});
  const stateRef = useRef(state);
  const [messages, setMessages] = useState([{ role: 'assistant', text: WELCOME }]);
  const [cards, setCards] = useState({});
  const [steps, setSteps] = useState([]);
  const [planText, setPlanText] = useState('');
  const [tripId, setTripId] = useState(null);
  const [localChecklistToken, setLocalChecklistToken] = useState(null);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [busyLabel, setBusyLabel] = useState(BUSY_LABELS[0]);
  const [errorText, setErrorText] = useState('');
  const [routeMode, setRouteMode] = useState('driving');
  const [routeLoading, setRouteLoading] = useState(false);
  const [placeTab, setPlaceTab] = useState('food');
  const [listening, setListening] = useState(false);
  const [speakReplies, setSpeakReplies] = useState(false);
  const [voiceNote, setVoiceNote] = useState('');
  const [locating, setLocating] = useState(false);
  const [showSteps, setShowSteps] = useState(true);
  const [tour, setTour] = useState(null);
  const [tourActiveStop, setTourActiveStop] = useState(0);
  const [tourLoading, setTourLoading] = useState(false);
  const [tourError, setTourError] = useState('');
  const [playKey, setPlayKey] = useState(0);
  const messagesEndRef = useRef(null);
  const recognitionRef = useRef(null);

  const setAgentState = (next) => {
    stateRef.current = next || {};
    setState(next || {});
  };

  const pushMessage = (role, text) => {
    setMessages((prev) => [...prev, { role, text }]);
  };

  function speak(text, force = false) {
    if (!window.speechSynthesis) return;
    if (!force && !speakReplies) return;
    try {
      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(stripMarkdown(text).slice(0, 3800));
      utterance.lang = 'en-IN';
      utterance.rate = 1.02;
      window.speechSynthesis.speak(utterance);
    } catch {}
  }

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages, busy, planText]);

  useEffect(() => {
    if (!busy) return undefined;
    let i = 0;
    setBusyLabel(BUSY_LABELS[0]);
    const id = setInterval(() => {
      i = (i + 1) % BUSY_LABELS.length;
      setBusyLabel(BUSY_LABELS[i]);
    }, 2800);
    return () => clearInterval(id);
  }, [busy]);

  useEffect(() => {
    return () => {
      try {
        recognitionRef.current?.abort();
      } catch {}
      window.speechSynthesis?.cancel();
    };
  }, []);

  async function sendMessage(text, overrideState = null) {
    const clean = (text ?? '').trim();
    if (!clean || busy) return;
    const baseState = overrideState || stateRef.current;
    const freshSearch = !baseState.destination;
    pushMessage('user', clean);
    setInput('');
    setErrorText('');
    if (freshSearch) {
      setCards({});
      setPlanText('');
      setTripId(null);
      setSteps([]);
      setTour(null);
      setTourError('');
      setTourActiveStop(0);
      setRouteMode('driving');
      setPlaceTab('food');
      setLocalChecklistToken(null);
      onChecklistToken?.(null);
    }
    setBusy(true);
    try {
      const now = new Date();
      const data = await api('/copilot/agent', {
        method: 'POST',
        body: {
          message: clean,
          state: baseState,
          local_hour: now.getHours(),
          local_weekday: (now.getDay() + 6) % 7,
        },
      });
      setAgentState(data.state || {});
      pushMessage('assistant', data.reply || 'Done.');
      setSteps(data.steps || []);
      const returnedCards = data.cards || {};
      setCards((prev) => {
        const next = { ...prev };
        if ('weather' in returnedCards) next.weather = returnedCards.weather;
        if ('places' in returnedCards) next.places = returnedCards.places;
        if ('routes' in returnedCards) next.routes = returnedCards.routes;
        return next;
      });
      if (data.plan_text) {
        setPlanText(data.plan_text);
        setTripId(data.trip_id || null);
        setTour(null);
        setTourError('');
        setRouteMode('driving');
        setPlaceTab('food');
        if (data.checklist_token) {
          setLocalChecklistToken(data.checklist_token);
          onChecklistToken?.(data.checklist_token);
        }
      }
      speak(data.reply);
    } catch (err) {
      setErrorText(err.message || 'Something went wrong.');
      pushMessage('assistant', `⚠️ ${err.message || 'Something went wrong. Please try again.'}`);
    } finally {
      setBusy(false);
    }
  }

  function newTrip() {
    const origin = stateRef.current.origin;
    setAgentState(origin ? { origin } : {});
    setMessages([{ role: 'assistant', text: WELCOME }]);
    setCards({});
    setSteps([]);
    setPlanText('');
    setTripId(null);
    setLocalChecklistToken(null);
    setErrorText('');
    setTour(null);
    setTourError('');
    setTourActiveStop(0);
    setRouteMode('driving');
    setPlaceTab('food');
    onChecklistToken?.(null);
    window.speechSynthesis?.cancel();
  }

  useEffect(() => {
    if (!seed?.destination || !seed?.nonce) return;
    const origin = stateRef.current.origin;
    const fresh = origin ? { origin } : {};
    stateRef.current = fresh;
    setState(fresh);
    setMessages([{ role: 'assistant', text: WELCOME }]);
    setCards({});
    setSteps([]);
    setPlanText('');
    setTripId(null);
    setErrorText('');
    setTour(null);
    setTourError('');
    setTourActiveStop(0);
    setLocalChecklistToken(null);
    onChecklistToken?.(null);
    const query = seed.destination.display_name || seed.destination.name;
    sendMessage(query, fresh);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seed?.nonce]);

  useEffect(() => {
    const origin = state.origin;
    const destination = state.destination;
    if (!origin || !destination || cards.routes) return undefined;
    let cancelled = false;
    setRouteLoading(true);
    const now = new Date();
    api('/copilot/route', {
      method: 'POST',
      body: {
        origin,
        destination,
        modes: ['driving', 'walking', 'cycling'],
        local_hour: now.getHours(),
        local_weekday: (now.getDay() + 6) % 7,
      },
    })
      .then((data) => {
        if (!cancelled) setCards((prev) => ({ ...prev, routes: data }));
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setRouteLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.origin?.lat, state.origin?.lon, state.destination?.lat, state.destination?.lon, cards.routes]);

  async function locateMe() {
    if (!navigator.geolocation) {
      setVoiceNote('Geolocation is not supported in this browser.');
      return;
    }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      async (position) => {
        const lat = position.coords.latitude;
        const lon = position.coords.longitude;
        let place = {
          name: 'Your location',
          display_name: `${lat.toFixed(3)}, ${lon.toFixed(3)}`,
          lat,
          lon,
          country: '',
          type: 'location',
        };
        try {
          const resolved = await api(`/copilot/reverse?lat=${lat}&lon=${lon}`);
          if (resolved) place = resolved;
        } catch {}
        setAgentState({ ...stateRef.current, origin: place });
        try {
          localStorage.setItem('wanderai_origin', JSON.stringify(place));
        } catch {}
        setCards((prev) => ({ ...prev, routes: null }));
        setVoiceNote(`Location set: ${place.name || place.display_name}`);
        setLocating(false);
      },
      (err) => {
        setLocating(false);
        setVoiceNote(
          err.code === 1
            ? 'Location permission was denied. Allow location in your browser and try again.'
            : 'Could not determine your location right now.',
        );
      },
      { enableHighAccuracy: true, timeout: 20000, maximumAge: 60000 },
    );
  }

  async function playTour() {
    if (tourLoading || !destination || !(places?.attractions?.length >= 1)) return;
    setTourLoading(true);
    setTourError('');
    const stops = [
      { name: destination.name, lat: destination.lat, lon: destination.lon },
      ...places.attractions.slice(0, 3).map((place) => ({
        name: place.name,
        lat: place.lat,
        lon: place.lon,
      })),
    ];
    try {
      const data = await api('/copilot/tour', {
        method: 'POST',
        body: { stops, mode: 'driving' },
      });
      setTour(data);
      setTourActiveStop(0);
      setPlayKey((k) => k + 1);
    } catch (err) {
      setTourError(err.message || 'Could not build the animated tour.');
    } finally {
      setTourLoading(false);
    }
  }

  function toggleVoice() {
    const SpeechRecognition =
      window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) {
      setVoiceNote('Voice input is not supported in this browser. Try Chrome or Edge.');
      return;
    }
    if (listening) {
      try {
        recognitionRef.current?.stop();
      } catch {}
      return;
    }
    try {
      const recognition = new SpeechRecognition();
      recognition.lang = 'en-IN';
      recognition.interimResults = true;
      recognition.continuous = false;
      recognition.onresult = (event) => {
        let transcript = '';
        for (let i = event.resultIndex; i < event.results.length; i += 1) {
          transcript += event.results[i][0].transcript;
        }
        setInput(transcript.trim());
      };
      recognition.onend = () => setListening(false);
      recognition.onerror = (event) => {
        setListening(false);
        setVoiceNote(
          event.error === 'not-allowed'
            ? 'Microphone permission was blocked. Allow microphone access and try again.'
            : `Voice input error: ${event.error}`,
        );
      };
      recognitionRef.current = recognition;
      recognition.start();
      setListening(true);
      setVoiceNote('Listening… speak now');
    } catch {
      setListening(false);
      setVoiceNote('Could not start voice input.');
    }
  }

  function handleKeyDown(event) {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      sendMessage(input);
    }
  }

  const weather = cards.weather;
  const currentWeather = weather?.current;
  const places = cards.places;
  const destination = state.destination;
  const origin = state.origin;
  const routesBundle = cards.routes;
  const activeBundle = routesBundle ? routesBundle[routeMode] : null;
  const activeRoute = activeBundle?.routes?.[0];
  const planHtml = useMemo(() => safeRenderMarkdown(planText), [planText]);
  const tourLegDistances = useMemo(
    () => (tour ? (tour.legs || []).map((leg) => leg.distance_km) : null),
    [tour],
  );
  const routeLabel = { driving: 'Driving', walking: 'Walking', cycling: 'Cycling' };
  const visiblePlaces =
    placeTab === 'food' ? places?.food || [] : places?.attractions || [];
  const destinationName = destination?.name || '';

  const googleNavigationUrl =
    origin && destination && activeRoute
      ? `https://www.google.com/maps/dir/?api=1&origin=${origin.lat},${origin.lon}&destination=${destination.lat},${destination.lon}&travelmode=${TRAVEL_MODES[routeMode] || 'driving'}`
      : null;
  const googleDestinationUrl = destination
    ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${destination.name}, ${destination.country || ''}`)}`
    : null;

  return (
    <div className="agent-tab">
      <div className="agent-grid">
        <section className="glass chat-card fade-up">
          <header className="chat-header">
            <div>
              <div className="eyebrow">REAL-WORLD TRAVEL AGENT</div>
              <h2>Plan with Copilot</h2>
            </div>
            <div className="chat-header-actions">
              <button
                type="button"
                className={`voice-toggle ${speakReplies ? 'is-on' : ''}`}
                onClick={() => {
                  const next = !speakReplies;
                  setSpeakReplies(next);
                  if (next) speak(messages[messages.length - 1]?.text || '', true);
                  else window.speechSynthesis?.cancel();
                }}
                title="Read assistant replies aloud"
              >
                {speakReplies ? '🔊 Voice on' : '🔇 Voice off'}
              </button>
              <button type="button" className="btn-soft" onClick={newTrip}>
                ✦ New trip
              </button>
            </div>
          </header>

          {destination && (
            <div className="trip-context">
              <span className="context-pill destination-pill">📍 {destination.name}</span>
              {state.days && <span className="context-pill">🗓 {state.days} days</span>}
              {state.budget_tier && <span className="context-pill">💳 {state.budget_tier}</span>}
              {state.travelers && <span className="context-pill">👥 {state.travelers} traveler{state.travelers > 1 ? 's' : ''}</span>}
              {state.interests?.length > 0 && (
                <span className="context-pill">✨ {state.interests.slice(0, 3).join(', ')}</span>
              )}
            </div>
          )}

          <div className="messages" aria-live="polite">
            {messages.map((message, index) => (
              <div
                key={`${index}-${message.role}`}
                className={`message-row ${message.role === 'user' ? 'user' : 'assistant'} bubble-in`}
              >
                {message.role === 'assistant' && <div className="bot-avatar">✦</div>}
                <div className="bubble">
                  <div
                    className="bubble-content"
                    dangerouslySetInnerHTML={{ __html: safeRenderMarkdown(message.text) }}
                  />
                </div>
              </div>
            ))}

            {messages.length === 1 && !busy && (
              <div className="suggestions">
                <span className="suggest-label">Try a place</span>
                {SUGGESTIONS.map((place) => (
                  <button
                    key={place}
                    type="button"
                    className="suggestion-chip"
                    onClick={() => sendMessage(place)}
                  >
                    {place}
                  </button>
                ))}
              </div>
            )}

            {busy && (
              <div className="message-row assistant bubble-in">
                <div className="bot-avatar spinning-avatar">✦</div>
                <div className="bubble thinking-bubble">
                  <div className="thinking-dots">
                    <span />
                    <span />
                    <span />
                  </div>
                  <span>{busyLabel}</span>
                </div>
              </div>
            )}
            <div ref={messagesEndRef} />
          </div>

          {errorText && <div className="inline-error">{errorText}</div>}

          <div className="composer">
            <textarea
              rows={1}
              value={input}
              onChange={(event) => setInput(event.target.value)}
              onKeyDown={handleKeyDown}
              placeholder={listening ? 'Listening… speak now' : 'Destination or city'}
              disabled={busy}
              aria-label="Message Travel Copilot"
            />
            <button
              type="button"
              className={`icon-button mic-button ${listening ? 'is-listening' : ''}`}
              onClick={toggleVoice}
              title={listening ? 'Stop listening' : 'Voice input'}
              aria-label="Voice input"
              disabled={busy}
            >
              {listening ? '■' : '🎙'}
            </button>
            <button
              type="button"
              className="send-button"
              onClick={() => sendMessage(input)}
              disabled={busy || !input.trim()}
              aria-label="Send message"
            >
              {busy ? <span className="mini-spinner" /> : '➤'}
            </button>
          </div>
          <div className="composer-meta">
            <button
              type="button"
              className="location-button"
              onClick={locateMe}
              disabled={locating || busy}
            >
              {locating ? '◌ Locating…' : '◎ Use my live location'}
            </button>
            <span className="voice-note">{voiceNote || (origin ? `From: ${origin.name}` : 'Voice + live location powered by your browser')}</span>
          </div>
        </section>

        <aside className="live-column">
          <section className="glass map-card fade-up delay-1">
            <div className="map-topline">
              <div>
                <div className="eyebrow">LIVE MAP</div>
                <h3>{destinationName || 'Your destination will appear here'}</h3>
              </div>
              {destination && (
                <a
                  className="map-link"
                  href={googleDestinationUrl}
                  target="_blank"
                  rel="noreferrer"
                >
                  Open in Google Maps ↗
                </a>
              )}
            </div>
            <div className="map-wrap">
              <MapView
                destination={destination}
                origin={origin}
                geometry={tour ? tour.geometry : activeRoute?.geometry || null}
                stops={tour ? tour.stops : null}
                legDistances={tour ? tourLegDistances : null}
                playKey={playKey}
                onActiveStop={tour ? (index) => setTourActiveStop(index) : undefined}
              />
              {tour && (
                <div className="tour-banner">
                  <span className="tour-badge">
                    STOP {Math.min(tourActiveStop + 1, tour.stops.length)}/{tour.stops.length}
                  </span>
                  <span className="tour-banner-text">
                    <strong>{tour.stops[tourActiveStop]?.name || 'Tour stop'}</strong>
                    <small>{tour.distance_km} km · ~{tour.duration_min} min drive · real OSRM route</small>
                  </span>
                  <button type="button" className="link-button" onClick={() => setTour(null)}>
                    Exit tour
                  </button>
                </div>
              )}
              <div className="map-legend">
                {!tour && origin && <span><i className="legend-dot origin" /> You</span>}
                {!tour && destination && <span><i className="legend-dot destination" /> Destination</span>}
                {tour && <span><i className="legend-dot moving" /> Animated tour</span>}
                {!destination && !origin && <span>Search a place to draw it here</span>}
              </div>
            </div>
            {steps.length > 0 && (
              <div className="agent-steps-wrap">
                <button
                  type="button"
                  className="steps-toggle"
                  onClick={() => setShowSteps((v) => !v)}
                >
                  <span className="pulse-dot" /> Agent activity · {steps.length} steps
                  <span className="steps-chevron">{showSteps ? '▾' : '▸'}</span>
                </button>
                {showSteps && (
                  <ol className="agent-steps">
                    {steps.map((step, index) => (
                      <li
                        key={`${step.key}-${index}`}
                        className={`agent-step status-${step.status || 'done'}`}
                        style={{ animationDelay: `${index * 70}ms` }}
                      >
                        <span className="step-icon">
                          {step.status === 'done' ? '✓' : step.status === 'warn' ? '!' : '·'}
                        </span>
                        <span className="step-text">
                          <strong>{step.label}</strong>
                          {step.detail && <small>{step.detail}</small>}
                        </span>
                      </li>
                    ))}
                  </ol>
                )}
              </div>
            )}
          </section>

          <div className="info-grid">
            <section className="glass info-card fade-up delay-2">
              <div className="card-label">Weather now</div>
              {currentWeather ? (
                <>
                  <div className="weather-main">
                    <span className="weather-icon">{currentWeather.icon}</span>
                    <div>
                      <div className="weather-temp">{Math.round(currentWeather.temp_c)}°C</div>
                      <div className="muted">{currentWeather.condition}</div>
                    </div>
                  </div>
                  <div className="weather-meta">
                    <span>Feels {Math.round(currentWeather.feels_like_c)}°C</span>
                    <span>💧 {currentWeather.humidity_pct}%</span>
                    <span>🌬 {Math.round(currentWeather.wind_kmh)} km/h</span>
                  </div>
                  <div className="forecast-row">
                    {(weather?.daily || []).slice(0, 4).map((day) => (
                      <div key={day.date} className="forecast-day">
                        <span>{new Date(day.date + 'T12:00:00').toLocaleDateString(undefined, { weekday: 'short' })}</span>
                        <span className="forecast-icon">{day.icon}</span>
                        <strong>{Math.round(day.temp_max_c)}°</strong>
                        <small>{Math.round(day.temp_min_c)}°</small>
                      </div>
                    ))}
                  </div>
                  <div className="source-line">Live from Open-Meteo</div>
                </>
              ) : (
                <p className="muted small">
                  {destination ? 'Fetching current weather…' : 'Type a destination to see live weather.'}
                </p>
              )}
            </section>

            <section className="glass info-card fade-up delay-3">
              <div className="card-label">Routes & traffic</div>
              {routesBundle ? (
                <>
                  <div className="mode-tabs">
                    {Object.keys(TRAVEL_MODES).map((mode) => (
                      <button
                        key={mode}
                        type="button"
                        className={routeMode === mode ? 'active' : ''}
                        onClick={() => {
                          setTour(null);
                          setRouteMode(mode);
                          setPlayKey((k) => k + 1);
                        }}
                      >
                        {routeLabel[mode]}
                      </button>
                    ))}
                  </div>
                  {activeBundle?.error ? (
                    <p className="muted small">Route service unavailable: {activeBundle.error}</p>
                  ) : activeRoute ? (
                    <>
                      <div className="route-numbers">
                        <div>
                          <strong>{activeRoute.duration_min}</strong>
                          <span>min</span>
                        </div>
                        <div>
                          <strong>{activeRoute.distance_km}</strong>
                          <span>km</span>
                        </div>
                        {routeMode === 'driving' && activeRoute.traffic && (
                          <div className={`traffic-chip traffic-${activeRoute.traffic.level}`}>
                            {activeRoute.traffic.label}
                          </div>
                        )}
                      </div>
                      {routeMode === 'driving' && activeRoute.traffic && (
                        <p className="traffic-note">
                          {activeRoute.traffic.is_live ? 'Live traffic' : 'Estimated traffic'} · not live congestion data
                        </p>
                      )}
                      {googleNavigationUrl && (
                        <a
                          className="btn-primary wide"
                          href={googleNavigationUrl}
                          target="_blank"
                          rel="noreferrer"
                        >
                          Navigate in Google Maps ↗
                        </a>
                      )}
                      {origin && destination && (
                        <p className="muted small from-to">
                          From {origin.name} → {destination.name}
                        </p>
                      )}
                      {activeRoute?.geometry && (
                        <button
                          type="button"
                          className="btn-soft wide replay-route"
                          onClick={() => {
                            setTour(null);
                            setPlayKey((k) => k + 1);
                          }}
                        >
                          ▶ Replay route animation
                        </button>
                      )}
                    </>
                  ) : (
                    <p className="muted small">No route found for this mode.</p>
                  )}
                </>
              ) : (
                <p className="muted small">
                  {origin && destination
                    ? routeLoading
                      ? 'Calculating routes from your location…'
                      : 'Routes unavailable right now.'
                    : 'Use “Use my live location” before or during planning to get routes and navigation.'}
                </p>
              )}
            </section>
          </div>

          <section className="glass info-card places-card fade-up delay-4">
            <div className="places-header">
              <div>
                <div className="card-label">Real places nearby</div>
                <h3>{places ? `${places.counts?.food || 0} restaurants · ${places.counts?.attractions || 0} attractions` : 'OpenStreetMap places'}</h3>
              </div>
              {places && (
                <div className="place-tabs">
                  <button
                    type="button"
                    className={placeTab === 'food' ? 'active' : ''}
                    onClick={() => setPlaceTab('food')}
                  >
                    🍜 Food
                  </button>
                  <button
                    type="button"
                    className={placeTab === 'attractions' ? 'active' : ''}
                    onClick={() => setPlaceTab('attractions')}
                  >
                    🏛 Attractions
                  </button>
                </div>
              )}
            </div>
            {places ? (
              <div className="places-list">
                {visiblePlaces.slice(0, 6).map((place) => (
                  <a
                    key={place.id}
                    className="place-row"
                    href={`https://www.google.com/maps/search/?api=1&query=${place.lat},${place.lon}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    <span className="place-glyph">{place.kind === 'food' ? '🍽' : '📷'}</span>
                    <span className="place-text">
                      <strong>{place.name}</strong>
                      <small>
                        {place.subcategory}
                        {place.cuisine ? ` · ${place.cuisine}` : ''} · {place.distance_km} km
                      </small>
                    </span>
                    <span className="place-arrow">↗</span>
                  </a>
                ))}
                {visiblePlaces.length === 0 && (
                  <p className="muted small">No named places found in OpenStreetMap for this area.</p>
                )}
              </div>
            ) : (
              <p className="muted small">
                {destination ? 'Searching OpenStreetMap for real restaurants and attractions…' : 'Places will appear after you choose a destination.'}
              </p>
            )}
            {places && <div className="source-line">Real places from OpenStreetMap contributors · Overpass API</div>}
          </section>
        </aside>
      </div>

      {planText && (
        <section className="glass plan-card fade-up">
          <div className="plan-head">
            <div>
              <div className="eyebrow">YOUR PLAN</div>
              <h2>
                {state.days}-day {destinationName} itinerary
              </h2>
              <p className="muted">
                Written by the local Ollama model using live weather & real OpenStreetMap places.
              </p>
            </div>
            <div className="plan-actions">
              {localChecklistToken && (
                <button
                  type="button"
                  className="btn-primary"
                  onClick={() => onOpenChecklist?.(localChecklistToken)}
                >
                  👥 Open group checklist
                </button>
              )}
              <button
                type="button"
                className="btn-soft"
                onClick={() => speak(planText, true)}
                title="Read the plan aloud"
              >
                🔊 Read aloud
              </button>
              {destination && places?.attractions?.length >= 1 && (
                <button type="button" className="btn-soft play-tour-button" onClick={playTour} disabled={tourLoading}>
                  {tourLoading ? 'Building tour…' : '▶ Play trip route'}
                </button>
              )}
            </div>
          </div>
          {tourError && <div className="inline-error">{tourError}</div>}
          <div
            className="plan-body markdown-body"
            dangerouslySetInnerHTML={{ __html: planHtml }}
          />
        </section>
      )}
    </div>
  );
}
