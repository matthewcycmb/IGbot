import { useEffect, useState } from 'react';
import { LoaderCircle } from 'lucide-react';

type Chat = { id: string; name: string; group: boolean; muted: boolean; stopped: boolean };
type Page = { items: Chat[]; cursor?: string };

export function Conversations({
  request,
  refresh,
  hasPlan,
  active,
}: {
  request: <T>(path: string, body?: object) => Promise<T>;
  active: boolean;
  refresh: () => Promise<unknown>;
  hasPlan: (id: string) => boolean;
}) {
  const [off, setOff] = useState(false);
  const [items, setItems] = useState<Chat[]>([]);
  const [search, setSearch] = useState('');
  const [cursor, setCursor] = useState<string>();
  const [next, setNext] = useState<string>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [confirm, setConfirm] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let current = true;
    setBusy(true);
    setError('');
    if (!active) {
      setBusy(false);
      return;
    }
    const query = new URLSearchParams();
    if (off) query.set('excluded', '1');
    if (next) query.set('cursor', next);
    request<Page>('chats' + (query.size ? '?' + query : ''))
      .then((page) => {
        if (!current) return;
        setItems((prev) =>
          Array.from(new Map([...(next ? prev : []), ...page.items].map((c) => [c.id, c])).values()),
        );
        setCursor(page.cursor === next ? undefined : page.cursor);
      })
      .catch(() => {
        if (current) setError('Unable to load chats. Please try again.');
      })
      .finally(() => {
        if (current) setBusy(false);
      });
    return () => {
      current = false;
    };
  }, [request, active, off, next, retry]);

  async function toggle(chat: Chat) {
    if (busy || chat.stopped) return;
    if (!chat.muted && hasPlan(chat.id) && confirm !== chat.id) {
      setConfirm(chat.id);
      return;
    }
    setBusy(true);
    setError('');
    try {
      await request('control', { action: chat.muted ? 'unmute' : 'mute', chatId: chat.id });
      setItems((old) => old.map((c) => (c.id === chat.id ? { ...c, muted: !chat.muted } : c)));
      setConfirm('');
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function tab(excluded: boolean) {
    if (off === excluded) return;
    setItems([]);
    setSearch('');
    setCursor(undefined);
    setNext(undefined);
    setConfirm('');
    setOff(excluded);
  }
  if (!active) return <p>Reconnect Instagram to manage conversations.</p>;
  const visible = items.filter(
    (c) => (!off || c.muted) && c.name.toLowerCase().includes(search.trim().toLowerCase()),
  );
  return (
    <>
      <p>
        All eligible DMs and groups are on by default, including new chats. Turn any chat off to stop planning
        there.
      </p>
      <div className="chat-tabs">
        <button aria-pressed={!off} onClick={() => tab(false)} disabled={busy}>
          All chats
        </button>
        <button aria-pressed={off} onClick={() => tab(true)} disabled={busy}>
          Turned off
        </button>
      </div>
      <input
        type="search"
        placeholder="Filter loaded chats"
        aria-label="Filter loaded chats"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
      />
      <div className="chat-list">
        {visible.map((c) => (
          <div key={c.id}>
            <div className="chat-line">
              <span>
                {c.name}
                <small>{c.stopped ? 'Opted out in Instagram' : c.group ? 'Group' : 'Direct message'}</small>
              </span>
              <button
                className="chat-switch"
                role="switch"
                aria-label={c.name}
                aria-checked={!c.muted}
                disabled={busy || c.stopped}
                onClick={() => toggle(c)}
              />
            </div>
            {confirm === c.id && (
              <div className="chat-warning">
                <p>Turning this off removes the chat’s plans and cancels its pending reminders.</p>
                <button className="secondary" disabled={busy} onClick={() => toggle(c)}>
                  Turn off
                </button>
                <button className="text" disabled={busy} onClick={() => setConfirm('')}>
                  Keep on
                </button>
              </div>
            )}
          </div>
        ))}
        {!busy && !visible.length && !error && (
          <p>{off && !search ? 'No chats are turned off.' : 'No matches in these chats.'}</p>
        )}
      </div>
      {busy && (
        <p role="status">
          <LoaderCircle size={16} className="spin" /> Updating conversations…
        </p>
      )}
      {error ? (
        <p role="alert">
          {error}{' '}
          <button className="text" onClick={() => setRetry(retry + 1)}>
            Retry
          </button>
        </p>
      ) : (
        cursor && (
          <button className="text alternative" disabled={busy} onClick={() => setNext(cursor)}>
            Load more chats
          </button>
        )
      )}
      <p className="fine">Changes save automatically. A participant’s “stop” stays in effect.</p>
    </>
  );
}
