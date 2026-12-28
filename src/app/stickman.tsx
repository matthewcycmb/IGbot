import type { CSSProperties } from 'react';
// The six pen strokes reveal the original artwork in sequence.
const strokes = [
  [
    'M11.76 1.01L11.41 1.03L11.07 1.09L10.75 1.18L10.45 1.31L10.19 1.47L9.96 1.66L9.78 1.86L9.64 2.09L9.56 2.33L9.53 2.57L9.56 2.81L9.64 3.05L9.78 3.27L9.96 3.48L10.19 3.67L10.45 3.83L10.75 3.95L11.07 4.05L11.41 4.10L11.76 4.12L12.11 4.10L12.45 4.05L12.78 3.95L13.07 3.83L13.34 3.67L13.57 3.48L13.75 3.27L13.89 3.05L13.97 2.81L13.99 2.57L13.97 2.33L13.89 2.09L13.75 1.86L13.57 1.66L13.34 1.47L13.07 1.31L12.78 1.18L12.45 1.09L12.11 1.03L11.76 1.01',
    '0ms',
    '94.04086760779661ms',
  ],
  ['M11.63 4.33L11.49 7.44L11.49 10.82L11.70 14.06', '94.04086760779661ms', '76.51421292337758ms'],
  ['M11.36 6.49L9.74 8.92L8.92 10.28L8.18 11.83L8.11 13.25', '170.5629329750292ms', '60.047638159387155ms'],
  [
    'M11.76 6.49L13.12 8.25L14.06 9.60L15.01 10.95L15.75 12.30L16.23 12.85',
    '230.6105711344164ms',
    '61.09201319210568ms',
  ],
  [
    'M11.49 13.93L10.68 16.36L10.01 18.59L9.26 20.28L8.86 23.39',
    '291.70258432652207ms',
    '77.57429284380616ms',
  ],
  [
    'M11.90 13.93L12.98 15.68L13.66 17.71L14.33 19.74L15.14 21.77L15.62 23.46',
    '369.2768771703282ms',
    '80.71527038581674ms',
  ],
];
export function Stickman() {
  const bounds = { maskUnits: 'userSpaceOnUse', x: -12, y: -12, width: 48, height: 48 };
  return (
    <svg viewBox="7.437 0 9.127 24" aria-hidden="true">
      <defs>
        <mask id="landing-stickman-pen" {...bounds}>
          {strokes.map(([d, start, duration]) => (
            <path
              key={d}
              d={d}
              fill="none"
              stroke="#fff"
              strokeWidth="2.704"
              strokeLinecap="round"
              strokeLinejoin="round"
              pathLength="1"
              style={{ '--pen-down': start, '--pen-ms': duration } as CSSProperties}
            />
          ))}
        </mask>
        <mask id="landing-stickman-dry" {...bounds} />
      </defs>
      <image
        href="/igbot/stickman.webp"
        x="7.437"
        y="0"
        width="9.127"
        height="24"
        preserveAspectRatio="none"
        mask="url(#landing-stickman-pen)"
      />
    </svg>
  );
}
