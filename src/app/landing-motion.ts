import { brush } from './landing-brush';
import ink from './landing-ink.json';

const penStyle = { color: '#1f2322', size: 36 };
type Player = { stop(): void };

function drawGlyph(canvas: HTMLCanvasElement, still: boolean, delayMs = 0) {
  const name = canvas.dataset.icon;
  if (!name) return;
  const shapes =
    name === 'ring'
      ? [{ tag: 'circle', props: { cx: '12', cy: '12', r: '9' } }]
      : brush.glyphs[name as keyof typeof brush.glyphs];
  if (!shapes) return;
  return brush.glyph(canvas, { ...penStyle, name: name === 'ring' ? 'glyph' : name, shapes, still, delayMs });
}

function mountDoodles(main: HTMLElement, signal: AbortSignal, reduced: boolean) {
  const players: Player[] = [];
  // Only the ring loops. Pause it when its section leaves the viewport.
  const rings = new Map<Element, ReturnType<typeof brush.ring>>();
  const visible = new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) {
      const ring = rings.get(target);
      if (isIntersecting) ring?.play();
      else ring?.stop();
    }
  });
  const draw = new IntersectionObserver(
    (entries, observer) => {
      if (signal.aborted) return;
      for (const { target, isIntersecting } of entries) {
        if (!isIntersecting) continue;
        observer.unobserve(target);
        let delay = 0;
        for (const canvas of target.querySelectorAll('canvas')) {
          if (canvas.dataset.icon === 'ring' && !reduced) {
            const ring = brush.ring(canvas, penStyle);
            rings.set(canvas, ring);
            visible.observe(canvas);
            ring.play();
            players.push(ring);
          } else {
            const player = drawGlyph(canvas, reduced, delay);
            if (player) {
              players.push(player);
              delay += player.plan.drawn;
            }
          }
        }
      }
    },
    { rootMargin: '0px 0px -25% 0px' },
  );
  main.querySelectorAll('.landing__doodles').forEach((element) => draw.observe(element));
  signal.addEventListener(
    'abort',
    () => {
      draw.disconnect();
      visible.disconnect();
      rings.clear();
      players.forEach((player) => player.stop());
    },
    { once: true },
  );
}

function examples(group: HTMLElement, signal: AbortSignal, reduced: boolean) {
  let current: HTMLElement | undefined;
  let player: Player | undefined;
  let timeout = 0;
  let warm = 0;
  function clear() {
    clearTimeout(timeout);
    current?.classList.remove('is-reacting');
    player?.stop();
    current = player = undefined;
  }
  for (const task of group.querySelectorAll<HTMLElement>('.home__task')) {
    function point(x: number, y: number) {
      const offset = (task.offsetParent ?? group).getBoundingClientRect();
      task.style.setProperty('--reaction-x', x - offset.left + 'px');
      task.style.setProperty('--reaction-y', y - offset.top + 'px');
    }
    function activate(pin: boolean) {
      clear();
      current = task;
      const canvas = task.querySelector('canvas');
      if (canvas) player = drawGlyph(canvas, reduced);
      if (pin) {
        task.classList.add('is-reacting');
        timeout = window.setTimeout(clear, 2000);
      }
    }
    task.addEventListener(
      'pointerenter',
      (e) => {
        if (e.pointerType !== 'mouse') return;
        clearTimeout(warm);
        point(e.clientX, e.clientY);
        activate(false);
      },
      { signal },
    );
    task.addEventListener('pointermove', (e) => point(e.clientX, e.clientY), { signal });
    task.addEventListener(
      'pointerleave',
      (e) => {
        if (e.pointerType !== 'mouse') return;
        clear();
        group.classList.add('is-warm');
        warm = window.setTimeout(() => group.classList.remove('is-warm'), 500);
      },
      { signal },
    );
    task.addEventListener(
      'pointerup',
      (e) => {
        if (e.pointerType === 'mouse') return;
        point(e.clientX, e.clientY);
        activate(true);
      },
      { signal },
    );
    task.addEventListener(
      'keydown',
      (e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        e.preventDefault();
        const box = task.getClientRects()[0];
        if (!box) return;
        point(box.left + box.width / 2, box.top);
        activate(true);
      },
      { signal },
    );
  }
  signal.addEventListener(
    'abort',
    () => {
      clear();
      clearTimeout(warm);
      group.classList.remove('is-warm');
    },
    { once: true },
  );
}

// Decode the supplied scan lines only after scrolling away from the hero.
// Each path is the part of the ink which fades at the same instant.
function makeMask(mask: SVGMaskElement) {
  const runs = ink.at.map(() => '');
  const start = (v: number) => +(v / 8 - 0.02).toFixed(3);
  ink.rows.split('/').forEach((line, index) => {
    let x = ink.x0;
    for (const [, length, letter] of line.matchAll(/(\d*)([.a-z])/g)) {
      const pixels = Number(length) || 1;
      if (letter !== '.') {
        const width = +(pixels / 8 + 0.04).toFixed(3);
        runs[letter.charCodeAt(0) - 97] +=
          'M' + start(x) + ' ' + start(index + ink.y0) + 'h' + width + 'v.165h-' + width + 'z';
      }
      x += pixels;
    }
  });
  for (const data of runs) {
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', data);
    path.setAttribute('fill', 'white');
    mask.append(path);
  }
}

function heroDrawing(hero: HTMLElement, signal: AbortSignal) {
  const words = hero.querySelectorAll('h1 .w');
  const image = hero.querySelector('image')!;
  const pen = hero.querySelector<SVGMaskElement>('#landing-stickman-pen')!;
  const dry = hero.querySelector<SVGMaskElement>('#landing-stickman-dry')!;
  const strokes = pen.querySelectorAll('path');
  const last = strokes[strokes.length - 1];
  const animations: Animation[] = [];
  let hidden = false;
  let redraw = 0;
  function stop() {
    animations.splice(0).forEach((animation) => animation.cancel());
    clearTimeout(redraw);
    redraw = 0;
  }
  function uncover() {
    if (!hidden && !signal.aborted) image.removeAttribute('mask');
  }
  if (last.getAnimations().some((animation) => animation.playState === 'running'))
    last.addEventListener('animationend', uncover, { signal, once: true });
  else uncover();
  function fade() {
    stop();
    if (!dry.firstChild) makeMask(dry);
    image.setAttribute('mask', 'url(#' + dry.id + ')');
    [...dry.children].forEach((path, i) => {
      animations.push(
        path.animate({ fillOpacity: [1, 0] }, { duration: 200, delay: ink.at[i], fill: 'both' }),
      );
    });
    words.forEach((word, i) => {
      const v = Math.sin(i * 12.9898) * 43758.5453;
      const delay = ((i + 0.6 * (v - Math.floor(v))) * 150) / (words.length + 1);
      animations.push(word.animate({ opacity: [1, 0] }, { duration: 200, delay, fill: 'both' }));
    });
  }
  function show() {
    stop();
    image.setAttribute('mask', 'url(#' + pen.id + ')');
    for (const stroke of strokes) {
      const delay = parseFloat(stroke.style.getPropertyValue('--pen-down'));
      const duration = parseFloat(stroke.style.getPropertyValue('--pen-ms'));
      const drawing = stroke.animate(
        [
          { strokeDasharray: '0 2', strokeOpacity: 0, offset: 0 },
          { strokeDasharray: '0 2', strokeOpacity: 1, offset: 0 },
          { strokeDasharray: '1 2', strokeOpacity: 1 },
        ],
        { duration, delay, fill: 'both' },
      );
      if (stroke === last) drawing.onfinish = uncover;
      animations.push(drawing);
    }
    words.forEach((word, i) => {
      animations.push(
        word.animate({ opacity: [0, 1] }, { duration: 400, delay: 250 + i * 50, fill: 'both' }),
      );
    });
  }
  signal.addEventListener(
    'abort',
    () => {
      stop();
      dry.replaceChildren();
      image.setAttribute('mask', 'url(#' + pen.id + ')');
    },
    { once: true },
  );
  return (past: boolean) => {
    if (hidden === past) return;
    hidden = past;
    if (past && redraw) {
      clearTimeout(redraw);
      redraw = 0;
    } else if (past) fade();
    else redraw = window.setTimeout(show, 120);
  };
}

export function mountLanding(main: HTMLElement, signal: AbortSignal) {
  if (signal.aborted) return;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const wide = matchMedia('(min-width: 769px)');
  const touch = matchMedia('(pointer: coarse)');
  const hero = main.querySelector<HTMLElement>('.landing__hero')!;
  const slot = main.querySelector<HTMLElement>('.landing__cta-slot')!;
  const button = main.querySelector<HTMLElement>('.landing__cta')!;
  const nativeGlide = CSS.supports('animation-timeline: scroll()');
  const animateHero = reduced ? undefined : heroDrawing(hero, signal);
  const boxes = [...main.querySelectorAll('figure')].map((figure) => ({
    figure,
    messages: figure.querySelectorAll('.dm__in,.dm__out,.dm__assistant'),
    caption: figure.querySelector('figcaption')!,
    labels: figure.querySelectorAll('.reveal-text'),
  }));
  let width = innerWidth,
    travel = 1,
    frame = 0;
  // The button stays near the footer in document order. Start its sticky
  // position at the placeholder below the headline, then glide down.
  function placeButton() {
    const rect = button.getBoundingClientRect();
    const target = slot.getBoundingClientRect();
    travel = Math.max(1, hero.getBoundingClientRect().bottom + scrollY);
    button.style.setProperty('--cta-glide-distance', travel + 'px');
    button.style.setProperty(
      '--cta-hero-y',
      target.top + scrollY + target.height / 2 - rect.top - rect.height / 2 + 'px',
    );
    button.setAttribute('data-placed', '');
  }
  function positionCaptions() {
    for (const { figure, messages, caption, labels } of boxes) {
      const bounds = figure.getBoundingClientRect();
      if (bounds.bottom <= 0 || bounds.top >= innerHeight) {
        figure.classList.remove('is-docked');
        labels.forEach((label) => label.classList.remove('is-in'));
        continue;
      }
      const baseline = innerHeight - parseFloat(getComputedStyle(caption).bottom);
      if (bounds.bottom <= baseline) figure.classList.add('is-docked');
      // Wait for the last DM to clear the floating caption.
      const lastMessage = Math.max(...Array.from(messages, (m) => m.getBoundingClientRect().bottom));
      const offset = baseline - caption.offsetHeight - 60 - lastMessage;
      const visible = offset >= 0 || figure.classList.contains('is-docked');
      labels.forEach((label) => label.classList.toggle('is-in', visible));
      const t = reduced ? 1 : Math.min(1, Math.max(0, offset / 160));
      figure.style.setProperty('--caption-y', -60 * (1 - t) ** 2 + 'px');
    }
  }
  function paint(resize = false) {
    frame = 0;
    const gap =
      button.getBoundingClientRect().top - button.previousElementSibling!.getBoundingClientRect().bottom;
    const landed = gap >= parseFloat(getComputedStyle(button).marginTop) - 1;
    const wasLanded = button.hasAttribute('data-landed');
    button.toggleAttribute('data-landed', landed);
    if (!landed && (resize || wasLanded)) placeButton();
    if (!nativeGlide) {
      const t = Math.min(1, Math.max(0, scrollY) / travel);
      button.style.setProperty('--cta-glide', String(t * t * (3 - 2 * t)));
    }
    if (!wide.matches) positionCaptions();
    animateHero?.(scrollY >= 120);
  }
  function schedule() {
    if (!frame) frame = requestAnimationFrame(() => paint());
  }
  window.addEventListener('scroll', schedule, { passive: true, signal });
  window.addEventListener(
    'resize',
    () => {
      const recalc = !touch.matches || innerWidth !== width;
      width = innerWidth;
      cancelAnimationFrame(frame);
      paint(recalc);
    },
    { signal },
  );

  const blocks = main.querySelectorAll('.reveal-text, .landing__photo');
  const disappear = [...main.querySelectorAll('.reveal-text .w, .landing__doodle, .reaction-anchor')].filter(
    (node) => !hero.contains(node),
  );
  const show = new IntersectionObserver(
    (entries, observer) => {
      if (signal.aborted) return;
      for (const { target, isIntersecting } of entries) {
        if (isIntersecting) {
          target.classList.add('is-in');
          observer.unobserve(target);
        }
      }
    },
    { rootMargin: '0px 0px -10% 0px' },
  );
  function topEdge(margin: number) {
    return new IntersectionObserver(
      (entries) => {
        if (signal.aborted) return;
        for (const { target, rootBounds, boundingClientRect, intersectionRatio } of entries) {
          if (!rootBounds) continue;
          const out = intersectionRatio < 1 && boundingClientRect.top < rootBounds.top;
          if (target.classList.contains('is-gone') === out) continue;
          target.classList.toggle('is-gone', out);
          target.classList.toggle('is-back', !out);
        }
      },
      { rootMargin: '-' + margin + 'px 0px 0px 0px', threshold: 1 },
    );
  }
  const words = topEdge(104),
    icons = topEdge(174);
  function disconnect() {
    show.disconnect();
    words.disconnect();
    icons.disconnect();
    for (const { figure, labels } of boxes) {
      figure.classList.remove('is-docked');
      figure.style.removeProperty('--caption-y');
      labels.forEach((label) => label.classList.remove('is-in'));
    }
    for (const item of disappear) item.classList.remove('is-gone', 'is-back');
  }
  function watch() {
    disconnect();
    for (const block of blocks) {
      if (!wide.matches && block.matches('figure .reveal-text')) continue;
      show.observe(block);
    }
    if (wide.matches) {
      for (const item of disappear) (item.matches('.reaction-anchor') ? icons : words).observe(item);
    }
    schedule();
  }
  watch();
  wide.addEventListener('change', watch, { signal });
  for (const block of blocks) {
    const box = block.getBoundingClientRect();
    if (box.top < innerHeight && box.bottom > 0) block.classList.add('is-shown', 'is-in');
  }
  main.classList.add('reveal-ready');
  main.querySelectorAll<HTMLElement>('.home__examples').forEach((group) => examples(group, signal, reduced));
  mountDoodles(main, signal, reduced);
  placeButton();
  cancelAnimationFrame(frame);
  paint();
  const glide = nativeGlide ? 0 : requestAnimationFrame(() => button.setAttribute('data-glide-ready', ''));
  document.fonts.ready.then(() => {
    if (!signal.aborted) {
      cancelAnimationFrame(frame);
      paint(true);
    }
  });
  signal.addEventListener(
    'abort',
    () => {
      cancelAnimationFrame(glide);
      cancelAnimationFrame(frame);
      disconnect();
      main.classList.remove('reveal-ready');
      blocks.forEach((block) => block.classList.remove('is-shown', 'is-in'));
      for (const key of ['data-placed', 'data-glide-ready', 'data-landed']) button.removeAttribute(key);
      for (const key of ['--cta-glide', '--cta-hero-y', '--cta-glide-distance'])
        button.style.removeProperty(key);
    },
    { once: true },
  );
}
