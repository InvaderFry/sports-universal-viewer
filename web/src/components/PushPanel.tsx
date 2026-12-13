import { useEffect, useRef, useState } from 'react';
import { useStoredState } from '../hooks';
import { disablePush, enablePush, pushInfo, pushRegistration, pushStatus, savePush, testPush, type PushDetail, type PushInfo } from '../push';

type State =
  | { kind: 'loading' }
  | { kind: 'off-server' }
  | { kind: 'unsupported' }
  | { kind: 'ready'; reg: ServiceWorkerRegistration; info: Extract<PushInfo, { enabled: true }>; sub: PushSubscription | null };

/**
 * Closed-app notifications for this device. Renders nothing unless the server
 * has push switched on. Uses the same league and event choices as in-app alerts.
 */
export function PushPanel({ leagues, events, close, onActive }: { leagues: string[]; events: string[]; close: number; onActive: (on: boolean) => void }) {
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [detail, setDetail] = useStoredState<PushDetail>('push-detail', 'generic');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    (async () => {
      const info = await pushInfo().catch((): PushInfo => ({ enabled: false }));
      if (!info.enabled) return live && setState({ kind: 'off-server' });
      const reg = await pushRegistration().catch(() => undefined);
      if (!reg) return live && setState({ kind: 'unsupported' });
      let sub = await reg.pushManager.getSubscription();
      // A browser subscription the server no longer knows (removed or expired) counts as off.
      if (sub && !(await pushStatus(sub.endpoint).catch(() => ({ subscribed: false }))).subscribed) sub = null;
      if (live) setState({ kind: 'ready', reg, info, sub });
    })();
    return () => { live = false; };
  }, []);

  const sub = state.kind === 'ready' ? state.sub : null;
  const pushEvents = state.kind === 'ready' ? events.filter(e => state.info.events.includes(e)) : [];
  const prefs = { leagues, events: pushEvents, close, detail };
  const key = JSON.stringify(prefs);
  const synced = useRef(key);

  useEffect(() => onActive(!!sub), [sub, onActive]);

  // Keep the server's copy of this device's choices current.
  useEffect(() => {
    if (!sub || synced.current === key) return;
    synced.current = key;
    if (!prefs.leagues.length || !prefs.events.length) {
      setNotice('Choose at least one league and one supported event to keep notifications on.');
      return;
    }
    savePush(sub, prefs).then(() => setNotice('Notification choices saved.'), (e: Error) => setNotice(e.message));
  }, [sub, key]); // eslint-disable-line react-hooks/exhaustive-deps

  if (state.kind === 'loading' || state.kind === 'off-server') return null;
  if (state.kind === 'unsupported') {
    return <fieldset className="push"><legend>When the app is closed</legend>
      <p className="muted">This browser can't receive notifications while the app is closed. On iPhone or iPad, add Fantasy Hub to your Home Screen and open it from there.</p>
    </fieldset>;
  }

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setNotice('');
    try { await action(); } catch (e) { setNotice(e instanceof Error ? e.message : 'Something went wrong.'); }
    setBusy(false);
  }
  const ready: Extract<State, { kind: 'ready' }> = state;

  return (
    <fieldset className="push"><legend>When the app is closed</legend>
      <p className="muted">Sends lead changes, close games, lineup warnings and finals from scheduled score checks during game windows, about every two minutes. Win-chance alerts need the open app.</p>
      <label><input type="checkbox" checked={detail === 'full'} onChange={e => setDetail(e.target.checked ? 'full' : 'generic')} /> Show league names and scores on the lock screen</label>
      {!sub ? (
        <button className="btn" disabled={busy || !leagues.length || !pushEvents.length} onClick={() => run(async () => {
          const next = await enablePush(ready.reg, ready.info.publicKey, prefs);
          synced.current = key;
          setState({ ...ready, sub: next });
          setNotice('Notifications are on for this device.');
        })}>Turn on for this device</button>
      ) : (
        <div className="push-actions">
          <button className="btn" disabled={busy} onClick={() => run(async () => {
            const { outcome } = await testPush(sub.endpoint);
            setNotice(outcome === 'sent' ? 'Test sent. It can take a few seconds to arrive.' : 'The push service did not accept the test. Try again later.');
          })}>Send test</button>
          <button className="btn" disabled={busy} onClick={() => run(async () => {
            await disablePush(sub);
            setState({ ...ready, sub: null });
            setNotice('Notifications are off for this device.');
          })}>Turn off for this device</button>
        </div>
      )}
      {!pushEvents.length && <p className="muted">Choose lead changes, close games, lineup warnings or finals above.</p>}
      {notice && <p role="status">{notice}</p>}
    </fieldset>
  );
}
