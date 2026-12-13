import { useContext } from 'react';
import { Preferences } from '../preferences';
import { useEffect, useRef, useState } from 'react';
import { changes, alertLabels, reliable } from '../alerts';
import { useStoredState } from '../hooks';
import type { LeagueCard } from '../types';
import { PushPanel } from './PushPanel';

function useSelection(key: string, initial: string) {
  const [raw, save] = useStoredState<string>(key, initial);
  const selected = new Set(raw.split(',').filter(Boolean));
  function toggle(id: string) {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    save([...next].join(','));
  }
  return { selected, toggle };
}

async function notify(title: string, body: string, tag: string) {
  const registration = await navigator.serviceWorker?.getRegistration();
  if (registration?.active) await registration.showNotification(title, { body, tag });
  else new Notification(title, { body, tag });
}

export function Alerts({ cards, week }: { cards: LeagueCard[]; week: number }) {
  const { close } = useContext(Preferences);
  const kinds = useSelection('alert-types', 'lead,lineup,final');
  const muted = useSelection('alert-muted', '');
  const [mode, setMode] = useStoredState<'off' | 'app' | 'device'>('alert-mode', 'off');
  const [notice, setNotice] = useState('');
  const [items, setItems] = useState<{ id: string; text: string }[]>([]);
  const [pushOn, setPushOn] = useState(false);
  const prior = useRef(new Map<string, LeagueCard>());
  const supported = typeof Notification !== 'undefined';
  const device = mode === 'device' && supported && Notification.permission === 'granted';

  useEffect(() => {
    const incoming = cards.flatMap(card => {
      const id = card.leagueId;
      if (!reliable(card, week)) return [];
      const last = prior.current.get(id);
      prior.current.set(id, card);
      if (mode === 'off' || !last || last === card || muted.selected.has(id)) return [];
      const messages = changes(last, card, week, kinds.selected, close);
      if (!messages.length) return [];
      const body = messages.join(' · ');
      if (device) void notify(card.leagueName, body, 'hub-' + id).catch(() =>
        setNotice('Device notification failed. Alerts are still shown here.'));
      return [{ id, text: card.leagueName + ' · ' + body }];
    });
    if (incoming.length) setItems(old => [...incoming, ...old].slice(0, 8));
  }, [cards, week, close, mode, device, kinds.selected, muted.selected]);

  async function enableDevice() {
    try {
      if (await Notification.requestPermission() === 'granted') {
        setMode('device');
        setNotice('');
        return;
      }
    } catch { /* Embedded browsers can block permission prompts. */ }
    setNotice('Notifications are blocked. Allow them in browser settings or use in-app alerts.');
  }

  return (
    <section className="alerts" aria-label="Game-day alerts">
      <details>
        <summary>Game-day alerts · {mode === 'off' ? (pushOn ? 'Closed app' : 'Off') : device ? 'Device and app' : 'In app'}{mode !== 'off' && pushOn ? ' + closed app' : ''}</summary>
        <p>Alerts compare live refreshes while this page is open. Updates pause in the background. Device alerts can show league names and scores on your lock screen.</p>
        <label><input type="checkbox" checked={mode !== 'off'} onChange={e => {
          setMode(e.target.checked ? 'app' : 'off');
          setItems([]);
          setNotice('');
        }} /> Enable alerts</label>
        {(mode !== 'off' || pushOn) && <>
          <div className="alert-options">
            <fieldset><legend>Events</legend>
              {Object.entries(alertLabels).map(([id, name]) => (
                <label key={id}><input type="checkbox" checked={kinds.selected.has(id)} onChange={() => kinds.toggle(id)} /> {id === 'close' ? `Within ${close} points` : name}</label>
              ))}
            </fieldset>
            <fieldset><legend>Leagues</legend>
              {cards.map(c => (
                <label key={c.leagueId}><input type="checkbox" checked={!muted.selected.has(c.leagueId)} onChange={() => muted.toggle(c.leagueId)} /> {c.leagueName}</label>
              ))}
            </fieldset>
          </div>
          {mode !== 'off' && supported && <button className="btn" onClick={() => device ? setMode('app') : void enableDevice()}>
            {device ? 'Use in-app alerts only' : 'Enable device notifications'}
          </button>}
          {notice && <p role="status">{notice}</p>}
        </>}
        <PushPanel leagues={cards.map(c => c.leagueId).filter(id => !muted.selected.has(id))} events={[...kinds.selected]} close={close} onActive={setPushOn} />
      </details>
      <div aria-live="polite">
        {items.length > 0 && <div className="alert-list">
          {items.map(({ id, text }, i) => <a key={i} href={'#/m/' + encodeURIComponent(id)}>{text}</a>)}
          <button className="btn" onClick={() => setItems([])}>Dismiss alerts</button>
        </div>}
      </div>
    </section>
  );
}
