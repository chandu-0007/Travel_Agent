import { useEffect, useState } from 'react';
import { api, isLoggedIn, logout } from './lib/api.js';
import AgentTab from './components/AgentTab.jsx';
import CompareTab from './components/CompareTab.jsx';
import JourneyTab from './components/JourneyTab.jsx';
import ChecklistTab from './components/ChecklistTab.jsx';

const TABS = [
  { id: 'agent', icon: '✈', label: 'Plan trip', hint: 'Chat with your AI agent' },
  { id: 'compare', icon: '⚖', label: 'Compare places', hint: 'Weather · places · routes' },
  { id: 'journeys', icon: '🚆', label: 'Journeys', hint: 'Trains · buses · flights' },
  { id: 'checklist', icon: '👥', label: 'Group checklist', hint: 'Pack together' },
];

function Brand() {
  return (
    <a className="brand" href="/">
      <span className="brand-mark">✦</span>
      <span className="brand-copy">
        <strong>WanderAI</strong>
        <small>Travel Copilot</small>
      </span>
    </a>
  );
}

function Splash() {
  return (
    <div className="splash">
      <div className="splash-mark">✦</div>
      <p>Opening your Travel Copilot…</p>
    </div>
  );
}

function PublicChecklist({ token }) {
  return (
    <div className="app-shell public-shell">
      <div className="aurora aurora-one" />
      <div className="aurora aurora-two" />
      <header className="topbar">
        <Brand />
        <div className="public-badge">Shared trip checklist</div>
        <a className="btn-soft" href="/copilot">Plan your own trip →</a>
      </header>
      <main className="main-wrap">
        <ChecklistTab token={token} standalone />
      </main>
      <footer className="app-footer">
        <span>Shared via WanderAI Travel Copilot</span>
        <span>Weather Open-Meteo · Places OpenStreetMap contributors · Routes OSRM</span>
      </footer>
    </div>
  );
}

export default function App() {
  const params = new URLSearchParams(window.location.search);
  const sharedToken = params.get('checklist');
  const [authenticated, setAuthenticated] = useState(false);
  const [tab, setTab] = useState(sharedToken ? 'checklist' : 'agent');
  const [checklistToken, setChecklistToken] = useState(null);
  const [seed, setSeed] = useState(null);
  const [user, setUser] = useState(null);

  useEffect(() => {
    if (sharedToken) return;
    if (!isLoggedIn()) {
      window.location.href =
        '/login?next=' + encodeURIComponent('/copilot' + window.location.search);
      return;
    }
    setAuthenticated(true);
    api('/auth/me')
      .then((me) => setUser(me))
      .catch(() => {});
  }, [sharedToken]);

  if (sharedToken) return <PublicChecklist token={sharedToken} />;
  if (!authenticated) return <Splash />;

  const handlePlanDestination = (place) => {
    setSeed({ destination: place, nonce: Date.now() });
    setTab('agent');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };
  const currentTab = TABS.find((item) => item.id === tab) || TABS[0];
  const displayName = user?.username || user?.email || 'Traveler';
  const initial = (displayName || 'T').slice(0, 1).toUpperCase();

  return (
    <div className="app-shell app-shell-pro">
      <div className="aurora aurora-one" />
      <div className="aurora aurora-two" />
      <div className="grid-glow" />

      <div className="pro-layout">
        <aside className="sidebar">
          <Brand />
          <div className="side-section-label">Workspace</div>
          <nav className="side-nav" aria-label="Travel Copilot modes">
            {TABS.map((item) => (
              <button
                type="button"
                key={item.id}
                className={`side-nav-item ${tab === item.id ? 'active' : ''}`}
                onClick={() => setTab(item.id)}
              >
                <span className="nav-icon">{item.icon}</span>
                <span className="nav-copy">
                  <strong>{item.label}</strong>
                  <small>{item.hint}</small>
                </span>
              </button>
            ))}
          </nav>

          <div className="side-section-label side-section-label-second">Shortcuts</div>
          <a className="side-link" href="/dashboard">
            <span className="nav-icon small">▦</span>
            <span className="nav-copy"><strong>Classic dashboard</strong><small>Original pages</small></span>
          </a>
          <a className="side-link" href="/">
            <span className="nav-icon small">⌂</span>
            <span className="nav-copy"><strong>Public site</strong><small>Home page</small></span>
          </a>

          <div className="sidebar-spacer" />

          <div className="sidebar-status">
            <span className="pulse-dot" />
            <div>
              <strong>Live data connected</strong>
              <small>Weather · places · routes · AI</small>
            </div>
          </div>

          <div className="sidebar-account">
            <span className="account-avatar">{initial}</span>
            <span className="account-copy">
              <strong>{displayName}</strong>
              <small>{user?.email || 'Signed in'}</small>
            </span>
            <button type="button" className="logout-icon" onClick={logout} title="Log out" aria-label="Log out">
              ⎋
            </button>
          </div>
        </aside>

        <div className="pro-workspace">
          <header className="pro-topbar">
            <div className="mobile-brand"><Brand /></div>
            <div className="workspace-title">
              <span className="workspace-dot" /> Travel workspace
              <span className="crumb-sep">/</span>
              <strong>{currentTab.label}</strong>
            </div>
            <div className="top-actions">
              <span className="live-pill"><span className="pulse-dot" /> Live data</span>
              <span className="user-pill"><span className="user-dot" />{displayName}</span>
            </div>
          </header>

          <main className="main-wrap pro-main">
            <div style={{ display: tab === 'agent' ? 'block' : 'none' }}>
              <AgentTab
                seed={seed}
                onChecklistToken={setChecklistToken}
                onOpenChecklist={(token) => {
                  if (token) setChecklistToken(token);
                  setTab('checklist');
                }}
              />
            </div>
            <div style={{ display: tab === 'compare' ? 'block' : 'none' }}>
              <CompareTab onPlanDestination={handlePlanDestination} />
            </div>
            <div style={{ display: tab === 'journeys' ? 'block' : 'none' }}>
              <JourneyTab />
            </div>
            <div style={{ display: tab === 'checklist' ? 'block' : 'none' }}>
              <ChecklistTab token={checklistToken} onTokenChange={setChecklistToken} />
            </div>
          </main>

          <footer className="app-footer">
            <span>
              Weather <strong>Open-Meteo</strong> · Maps, places & routes <strong>OpenStreetMap contributors / OSRM</strong> ·
              Transit <strong>Transitous / GTFS</strong> · AI <strong>local Ollama</strong>
            </span>
            <span>Traffic levels are estimates, not live traffic data. Check official sources before travelling.</span>
          </footer>
        </div>
      </div>
    </div>
  );
}
