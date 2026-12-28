import Link from 'next/link';

const links = [
  ['blog', 'How it works'],
  ['privacy-policy', 'Privacy'],
  ['terms', 'Pilot guide'],
  ['support', 'Help'],
];

export function GuideLinks({ landing = false, current }: { landing?: boolean; current?: string }) {
  return (
    <footer
      className={landing ? 'landing__footer' : 'legal-links'}
      data-reach={landing ? 'footer' : undefined}
    >
      <p className={landing ? undefined : 'legal-links__copyright'}>Copyright © 2026 IG bot</p>
      <nav className={landing ? undefined : 'legal-links__list'} aria-label="About IG bot">
        {links.map(([slug, label]) => (
          <Link key={slug} href={'/' + slug} aria-current={current === slug ? 'page' : undefined}>
            {label}
          </Link>
        ))}
      </nav>
    </footer>
  );
}
