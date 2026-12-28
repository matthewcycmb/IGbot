import { useEffect, useState } from 'react';
import { Check, Copy, LoaderCircle } from 'lucide-react';

export type Handoff =
  | { value: string; deadline: number; expired?: never }
  | { value?: never; deadline?: number; expired?: boolean };

export type ApprovalBrowser = 'desktop' | 'mobile' | 'android-firefox' | 'ios-safari' | 'ios-other';

// Used only for instructions. A browser string cannot tell us whether a user
// enabled the extension or approved access. iPadOS can request desktop sites.
export function approvalBrowser({ userAgent, platform, maxTouchPoints }: Navigator): ApprovalBrowser {
  if (/iPhone|iPad|iPod/i.test(userAgent) || (platform === 'MacIntel' && maxTouchPoints > 1)) {
    const safari =
      /Version\/\S+.*Safari\//i.test(userAgent) &&
      !/CriOS|FxiOS|EdgiOS|OPiOS|DuckDuckGo|GSA\/|Instagram|FBAN|FBAV/i.test(userAgent);
    return safari ? 'ios-safari' : 'ios-other';
  }
  if (/Android.*Firefox\//i.test(userAgent)) return 'android-firefox';
  return /Android|Mobile/i.test(userAgent) ? 'mobile' : 'desktop';
}

function Countdown({ deadline }: { deadline: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const seconds = Math.max(0, Math.ceil((deadline - now) / 1000));
  return (
    <span role="timer" aria-label="Time remaining">
      {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}
    </span>
  );
}

export function Pairing({
  handoff,
  busy,
  start,
  browser,
}: {
  handoff: Handoff;
  busy: boolean;
  start: () => void;
  browser: ApprovalBrowser;
}) {
  const [copyState, setCopyState] = useState<'ready' | 'copied' | 'manual'>('ready');
  const ios = browser === 'ios-safari';
  const copied = copyState === 'copied';
  const copy = async () => {
    if (!handoff.value || Date.now() >= handoff.deadline) return;
    try {
      await navigator.clipboard.writeText(handoff.value);
      setCopyState('copied');
    } catch {
      setCopyState('manual');
    }
  };
  if (busy) return <p role="status">Checking your connection…</p>;
  return (
    <div className="pairing">
      {handoff.value ? (
        <>
          {ios ? (
            <p>
              Sign in only at <b>Instagram.com</b> in the same Safari profile you use for approval.
            </p>
          ) : (
            <p>
              {browser === 'mobile'
                ? 'On your computer, use the browser where you’re signed in to Instagram.'
                : 'Use this browser with Instagram.com signed in.'}{' '}
              Open <b>UniLogin</b> and choose <b>Link a profile</b>.
            </p>
          )}
          <div className="pair-code">
            <code dir="ltr">{handoff.value}</code>
            <button
              className={ios ? 'primary copy-code' : 'text'}
              aria-label={copied ? 'Code copied' : 'Copy pairing code'}
              onClick={copy}
            >
              {copied ? <Check size={18} /> : <Copy size={18} />}
              {ios && <span aria-live="polite">{copied ? 'Copied' : 'Copy code'}</span>}
            </button>
          </div>
          {ios ? (
            <>
              {copyState === 'manual' && (
                <p role="status">Touch and hold the code to copy it, or enter it by hand.</p>
              )}
              <ol className="safari-steps">
                <li>
                  Open Safari’s page menu and tap <b>UniLogin</b>.
                </li>
                <li>
                  Choose <b>Link a profile</b> and paste your code.
                </li>
                <li>Check the Instagram username, approve and return to this tab.</li>
              </ol>
            </>
          ) : (
            <p>
              {copyState === 'manual'
                ? 'Type the code above into the extension. '
                : copied
                  ? 'Code copied. Paste it into the extension. '
                  : 'Enter this code in the extension. '}
              Check the Instagram username and approve.
            </p>
          )}
        </>
      ) : handoff.deadline ? (
        <p>Finish the approval you started. We’ll update this page as soon as it’s verified.</p>
      ) : handoff.expired ? (
        <p role="status">This code expired. You can start again here.</p>
      ) : null}
      {handoff.deadline && (
        <div className="pair-progress">
          <span role="status">
            <LoaderCircle size={15} className="spin" /> Waiting for approval
          </span>
          <Countdown deadline={handoff.deadline} />
        </div>
      )}
      {!handoff.value && (
        <button className="primary full" onClick={start}>
          {handoff.deadline || handoff.expired ? 'Get a new code' : 'Try again'}
        </button>
      )}
      {handoff.value && (
        <>
          <p className="fine">
            Keep this code private. Paste it only in UniLogin. Approval gives Unipile access to your Instagram
            session. IG bot never asks for your password.
          </p>
          <details className="pair-help">
            <summary>Need help approving?</summary>
            {ios ? (
              <p>
                This is an experimental feature. Install the private IGbot Approval build, then enable
                UniLogin in Safari’s extension settings. If your code expires, request a new one here.
              </p>
            ) : (
              <p>
                {browser === 'android-firefox' &&
                  'Firefox for Android is experimental. If the add-on is unavailable, use a computer. '}
                In Chrome, Edge or Firefox, find the UniLogin extension in your browser’s add-on store. Sign
                in only at Instagram.com. Come back here after approval.
              </p>
            )}
          </details>
        </>
      )}
    </div>
  );
}
