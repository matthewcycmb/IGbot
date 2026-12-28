import type { Metadata, Viewport } from 'next';
import './landing.css';
import './styles.css';

export const metadata: Metadata = {
  title: process.env.HUGO_DASHBOARD === '1' ? 'Hugo' : 'IG bot',
  description: 'An assistant that lives in your Instagram DMs and remembers your plans.',
  robots: { index: false, follow: false },
};
export const viewport: Viewport = {
  colorScheme: 'light dark',
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#ffffff' },
    { media: '(prefers-color-scheme: dark)', color: '#000000' },
  ],
};
export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
