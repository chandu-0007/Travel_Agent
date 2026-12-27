import { useEffect, useState } from 'react';
import { api } from '../lib/api.js';

const CATEGORY_OPTIONS = ['Documents', 'Bookings', 'Packing', 'Food', 'Other'];

function savedName(token) {
  try {
    return localStorage.getItem(`wanderai_checklist_name_${token}`) || '';
  } catch {
    return '';
  }
}

export default function ChecklistTab({ token, onTokenChange, standalone = false }) {
  const [payload, setPayload] = useState(null);
  const [loading, setLoading] = useState(Boolean(token));
  const [error, setError] = useState('');
  const [name, setName] = useState(token ? savedName(token) : '');
  const [nameDraft, setNameDraft] = useState(token ? savedName(token) : '');
  const [joining, setJoining] = useState(false);
  const [newText, setNewText] = useState('');
  const [newCategory, setNewCategory] = useState('Packing');
  const [adding, setAdding] = useState(false);
  const [pendingId, setPendingId] = useState('');
  const [copied, setCopied] = useState(false);
  const [creating, setCreating] = useState(false);
  const [creatingLink, setCreatingLink] = useState(false);

  useEffect(() => {
    setName(token ? savedName(token) : '');
    setNameDraft(token ? savedName(token) : '');
    setPayload(null);
    setError('');
    if (!token) {
      setLoading(false);
      return undefined;
    }
    let alive = true;
    async function fetchChecklist(silent = false) {
      if (!silent) setLoading(true);
      try {
        const data = await api(`/copilot/checklist/${encodeURIComponent(token)}`, { auth: false });
        if (alive) {
          setPayload(data);
          setError('');
        }
      } catch (err) {
        if (alive && !silent) setError(err.message || 'Could not load checklist.');
      } finally {
        if (alive && !silent) setLoading(false);
      }
    }
    fetchChecklist();
    const interval = setInterval(() => {
      if (document.visibilityState === 'visible') fetchChecklist(true);
    }, 4000);
    return () => {
      alive = false;
      clearInterval(interval);
    };
  }, [token]);

  async function joinChecklist(event) {
    event.preventDefault();
    const clean = nameDraft.trim();
    if (!clean) {
      setError('Please enter your name to join.');
      return;
    }
    setJoining(true);
    setError('');
    try {
      const data = await api(`/copilot/checklist/${token}/join`, {
        method: 'POST',
        body: { name: clean },
        auth: false,
      });
      try {
        localStorage.setItem(`wanderai_checklist_name_${token}`, clean);
      } catch {}
      setName(clean);
      setPayload((prev) => (prev ? { ...prev, checklist: data.checklist } : prev));
    } catch (err) {
      setError(err.message || 'Could not join.');
    } finally {
      setJoining(false);
    }
  }

  async function toggleItem(item) {
    if (!name) {
      setError('Enter your name above first, then you can tick items.');
      return;
    }
    setPendingId(item.id);
    setError('');
    try {
      const data = await api(`/copilot/checklist/${token}/items/${item.id}`, {
        method: 'PATCH',
        body: { is_done: !item.done, actor_name: name },
        auth: false,
      });
      setPayload((prev) => (prev ? { ...prev, checklist: data.checklist } : prev));
    } catch (err) {
      setError(err.message || 'Could not update item.');
    } finally {
      setPendingId('');
    }
  }

  async function addItem(event) {
    event.preventDefault();
    if (newText.trim().length < 2) return;
    setAdding(true);
    setError('');
    try {
      const data = await api(`/copilot/checklist/${token}/items`, {
        method: 'POST',
        body: { text: newText.trim(), category: newCategory },
        auth: false,
      });
      setPayload((prev) => (prev ? { ...prev, checklist: data.checklist } : prev));
      setNewText('');
    } catch (err) {
      setError(err.message || 'Could not add item.');
    } finally {
      setAdding(false);
    }
  }

  async function deleteItem(itemId) {
    if (!window.confirm('Remove this item from the shared checklist for everyone?')) return;
    setPendingId(itemId);
    setError('');
    try {
      const data = await api(`/copilot/checklist/${token}/items/${itemId}`, {
        method: 'DELETE',
        auth: false,
      });
      setPayload((prev) => (prev ? { ...prev, checklist: data.checklist } : prev));
    } catch (err) {
      setError(err.message || 'Could not delete item.');
    } finally {
      setPendingId('');
    }
  }

  async function copyLink() {
    if (!payload?.share_url) return;
    try {
      await navigator.clipboard.writeText(payload.share_url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setError('Could not copy the link. Select the field and copy it manually.');
    }
  }

  function shareWhatsApp() {
    if (!payload?.share_url) return;
    const trip = payload.trip || {};
    const checklist = payload.checklist || {};
    const done = (checklist.items || []).filter((item) => item.done).length;
    const total = (checklist.items || []).length;
    const text =
      `✈️ Our ${trip.destination || 'trip'} checklist (${trip.days || ''} days) — ${done}/${total} done\n` +
      `Join our WanderAI group checklist here:\n${payload.share_url}\n` +
      `Add your name, tick what you've packed and add anything we forgot.`;
    window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, '_blank', 'noopener,noreferrer');
  }

  async function useLatestTrip() {
    setCreating(true);
    setError('');
    try {
      const trips = await api('/trips');
      if (!trips?.length) {
        setError('No saved trips yet. Generate a plan with the Copilot first.');
        return;
      }
      setCreatingLink(true);
      const data = await api(`/copilot/trips/${trips[0].id}/share`, { method: 'POST' });
      setPayload(data);
      onTokenChange?.(data.checklist.token);
    } catch (err) {
      setError(err.message || 'Could not create checklist.');
    } finally {
      setCreating(false);
      setCreatingLink(false);
    }
  }

  if (!token) {
    return (
      <section className="glass checklist-empty fade-up">
        <div className="empty-orbit">👥</div>
        <div className="eyebrow">FRIENDS' GROUP CHECKLIST</div>
        <h1>Plan together, pack together</h1>
        <p className="muted">
          Create a shareable checklist from your latest trip. Friends open the link, enter their name, and tick
          items from their phone — everything syncs automatically. Then send the link to your WhatsApp group.
        </p>
        <button type="button" className="btn-primary" onClick={useLatestTrip} disabled={creating || creatingLink}>
          {creating || creatingLink ? 'Preparing checklist…' : '＋ Create checklist for my latest trip'}
        </button>
        {error && <div className="inline-error">{error}</div>}
      </section>
    );
  }

  if (loading && !payload) {
    return (
      <section className="glass checklist-empty fade-up">
        <div className="orb-loader"><span /></div>
        <p className="muted">Loading shared checklist…</p>
      </section>
    );
  }

  if (error && !payload) {
    return (
      <section className="glass checklist-empty fade-up">
        <div className="empty-orbit">🔗</div>
        <h1>Checklist link problem</h1>
        <p className="muted">{error}</p>
      </section>
    );
  }

  if (!payload) return null;

  const { checklist, trip, share_url: shareUrl } = payload;
  const items = checklist.items || [];
  const members = checklist.members || [];
  const doneCount = items.filter((item) => item.done).length;
  const progress = items.length ? Math.round((doneCount / items.length) * 100) : 0;
  const categories = [...new Set(items.map((item) => item.category || 'Other'))];
  const allCategories = [...new Set([...CATEGORY_OPTIONS, ...categories])];

  return (
    <div className={`checklist-tab ${standalone ? 'standalone' : ''}`}>
      <section className="glass checklist-hero fade-up">
        <div className="checklist-title-row">
          <div>
            <div className="eyebrow">FRIENDS' GROUP CHECKLIST</div>
            <h1>{trip?.destination || 'Trip'} — plan together</h1>
            <div className="trip-context">
              {trip?.days && <span className="context-pill">🗓 {trip.days} days</span>}
              {trip?.travelers && <span className="context-pill">👥 {trip.travelers} traveler{trip.travelers > 1 ? 's' : ''}</span>}
              <span className="context-pill">🔄 Synced live every 4s</span>
            </div>
          </div>
          <div className="progress-ring" style={{ '--progress': `${progress * 3.6}deg` }}>
            <div>
              <strong>{doneCount}/{items.length}</strong>
              <small>packed</small>
            </div>
          </div>
        </div>
        <div className="checklist-progress">
          <div className="progress-track"><div className="progress-fill" style={{ width: `${progress}%` }} /></div>
          <span>{progress}% ready</span>
        </div>
        {members.length > 0 && (
          <div className="members-row">
            <span className="card-label">In this group</span>
            {members.map((member) => (
              <span className={`member-chip ${member.name === name ? 'me' : ''}`} key={member.id}>
                <span className="member-avatar">{member.name.slice(0, 1).toUpperCase()}</span>
                {member.name}{member.name === name ? ' (you)' : ''}
              </span>
            ))}
          </div>
        )}
      </section>

      <section className="glass checklist-share fade-up delay-1">
        <div className="share-copy">
          <div className="card-label">Invite your friends</div>
          <p className="muted small">
            Send this link to your WhatsApp group. Each friend enters their name on their phone and ticks items —
            changes appear here within seconds.
          </p>
          <div className="share-link-row">
            <input readOnly value={shareUrl} onFocus={(event) => event.target.select()} aria-label="Shareable checklist link" />
            <button type="button" className="btn-soft" onClick={copyLink}>{copied ? '✓ Copied' : 'Copy link'}</button>
          </div>
          <p className="muted tiny">
            WhatsApp opens a share screen — choose your group there. WhatsApp does not allow bots to post into
            groups automatically. A localhost link works only on this PC; deploy the app to a public URL for
            phones outside your network.
          </p>
        </div>
        <button type="button" className="btn-whatsapp" onClick={shareWhatsApp}>
          <span className="whatsapp-glyph">◉</span>
          Share to WhatsApp group
        </button>
      </section>

      {!name ? (
        <section className="glass join-card fade-up delay-2">
          <div className="join-icon">👋</div>
          <div>
            <h3>Join the group checklist</h3>
            <p className="muted small">Enter your name so friends can see who ticked what.</p>
          </div>
          <form className="join-form" onSubmit={joinChecklist}>
            <input
              value={nameDraft}
              onChange={(event) => setNameDraft(event.target.value)}
              placeholder="Your name"
              maxLength={60}
              aria-label="Your name"
            />
            <button type="submit" className="btn-primary" disabled={joining || !nameDraft.trim()}>
              {joining ? 'Joining…' : 'Join checklist'}
            </button>
          </form>
        </section>
      ) : (
        <div className="joined-banner">
          <span>✓ You are <strong>{name}</strong></span>
          <button
            type="button"
            className="link-button"
            onClick={() => {
              try {
                localStorage.removeItem(`wanderai_checklist_name_${token}`);
              } catch {}
              setName('');
              setNameDraft('');
            }}
          >
            Change name
          </button>
        </div>
      )}

      {error && <div className="inline-error">{error}</div>}

      <div className="checklist-columns">
        {categories.map((category, index) => (
          <section
            className="glass checklist-category fade-up"
            key={category}
            style={{ animationDelay: `${120 + index * 80}ms` }}
          >
            <header className="category-head">
              <h3>
                {category === 'Documents' ? '📄' : category === 'Bookings' ? '🎫' : category === 'Packing' ? '🎒' : category === 'Food' ? '🍜' : '📌'} {category}
              </h3>
              <span className="category-count">
                {items.filter((item) => (item.category || 'Other') === category && item.done).length}/
                {items.filter((item) => (item.category || 'Other') === category).length}
              </span>
            </header>
            <div className="check-items">
              {items
                .filter((item) => (item.category || 'Other') === category)
                .map((item) => (
                  <div className={`check-item ${item.done ? 'is-done' : ''}`} key={item.id}>
                    <button
                      type="button"
                      className={`check-button ${item.done ? 'checked' : ''}`}
                      onClick={() => toggleItem(item)}
                      disabled={pendingId === item.id}
                      aria-label={item.done ? `Mark ${item.text} as not done` : `Mark ${item.text} as done`}
                    >
                      {item.done ? '✓' : ''}
                    </button>
                    <div className="check-text">
                      <span>{item.text}</span>
                      {item.done && item.done_by && <small>done by {item.done_by}</small>}
                    </div>
                    <button
                      type="button"
                      className="delete-item"
                      onClick={() => deleteItem(item.id)}
                      disabled={pendingId === item.id}
                      title="Remove item"
                      aria-label={`Remove ${item.text}`}
                    >
                      ×
                    </button>
                  </div>
                ))}
            </div>
          </section>
        ))}
      </div>

      <form className="glass add-item-form fade-up" onSubmit={addItem}>
        <div className="add-item-title">＋ Add something to the group list</div>
        <div className="add-item-row">
          <input
            value={newText}
            onChange={(event) => setNewText(event.target.value)}
            placeholder="e.g. Book airport transfer"
            maxLength={200}
            aria-label="New checklist item"
          />
          <select value={newCategory} onChange={(event) => setNewCategory(event.target.value)} aria-label="Category">
            {allCategories.map((category) => (
              <option key={category} value={category}>{category}</option>
            ))}
          </select>
          <button type="submit" className="btn-primary" disabled={adding || newText.trim().length < 2}>
            {adding ? 'Adding…' : 'Add item'}
          </button>
        </div>
      </form>

      <p className="checklist-footnote muted small">
        Shared with a private link. Anyone with the link can view and edit this checklist. Last updated{' '}
        {checklist.updated_at ? new Date(checklist.updated_at).toLocaleTimeString() : 'just now'}.
      </p>
    </div>
  );
}
