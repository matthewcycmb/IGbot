import { LockKeyhole } from 'lucide-react';
import { Connect } from './Connect';
import s from './connect.module.css';

export const metadata = {
  title: 'Set up Hugo',
  description: 'Save your booking preferences for your private chat with Hugo.',
};

function Hugo() {
  return (
    <div className={s.brand}>
      <svg aria-hidden="true" width="44" height="44" viewBox="0 0 48 48" fill="none">
        <circle cx="24" cy="24" r="24" fill="#3364ed" />
        <g transform="rotate(-9 24 24)">
          <path d="M13 21C13 7 33 7 35 20c0 6 7 6 4 13-3 8-27 7-29 0-2-6 3-7 3-12Z" fill="#fffaf2" />
          <path
            d="M15 13c-6-1-12 10-9 14 5 6 12-9 9-14Zm16 0c6-2 14 10 11 14-4 5-12-8-11-14Z"
            fill="#28232b"
          />
          <ellipse cx="20" cy="20" rx="5" ry="6" fill="#28232b" />
          <circle cx="21" cy="21" r="1.25" fill="white" />
          <circle cx="29" cy="21" r="1.35" fill="#28232b" />
          <path d="M23 31v3a2.6 2.6 0 1 0 5.2 0v-3Z" fill="#ff858a" />
          <path d="M22 26c0-2 7-2 7 0s-2.7 3.4-3.5 3.4S22 28 22 26Z" fill="#28232b" />
          <path d="M19 30q3 4 6.5 0 3 3.5 6 0" stroke="#28232b" strokeWidth="1.4" strokeLinecap="round" />
        </g>
      </svg>
      Hugo
    </div>
  );
}

export default function ConnectPage() {
  return (
    <div className={`canvas ${s.page}`}>
      <main className={s.panel}>
        <div className={s.header}>
          <Hugo />
          <a href="/privacy-policy" target="_blank" rel="noopener noreferrer">
            <LockKeyhole size={14} /> Privacy
          </a>
        </div>
        <noscript>Turn on JavaScript to set up Hugo. You can still chat on Instagram without setup.</noscript>
        <Connect />
      </main>
    </div>
  );
}
