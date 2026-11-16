// The clothes rail and the looks carousel. No library, no animation loop: classes and CSS transitions do the moving.
const $ = <T extends HTMLElement = HTMLElement>(s: string, r: ParentNode = document) => r.querySelector<T>(s);
const $$ = <T extends HTMLElement = HTMLElement>(s: string, r: ParentNode = document) => Array.from(r.querySelectorAll<T>(s));
const calm = () => matchMedia('(prefers-reduced-motion:reduce)').matches;
const rtl = () => document.documentElement.dir === 'rtl';
const FOCUSABLE = 'button:not([disabled]):not([hidden]),a[href],[tabindex]:not([tabindex="-1"])';

/** `order(name)`: the visitor wants this colour; the page takes them to the order. */
export function mountRails(order: (colour: string) => void) {
  $$('[data-rail]').forEach((rl) => {
    const track = $('.rl-t', rl)!, items = $$('.rl-i', rl), btns = items.map((li) => $<HTMLButtonElement>('.rl-p', li)!);
    const dots = $$<HTMLButtonElement>('.rl-dots button', rl.parentElement!);
    const dlg = $('.rl-dlg', rl.closest('.rail')!);
    const n = items.length;
    if (!n) return;
    let cur = Math.floor((n - 1) / 2), on = false, timer = 0;

    const px = (name: string) => parseFloat(getComputedStyle(rl).getPropertyValue(name)) || 0;
    // Where the current piece sits once the slots settle, so the track can centre it on a narrow screen.
    const centre = () => {
      const slot = px('--slot'), wide = px('--gw') + 14, w = rl.clientWidth;
      const total = (n - 1) * slot + (on ? wide : slot);
      if (total <= w) { track.style.transform = ''; return; }
      const fromStart = cur * slot + (on ? wide : slot) / 2;
      const shift = w / 2 - ((w - total) / 2 + fromStart);
      track.style.transform = `translateX(${rtl() ? -shift : shift}px)`;
    };
    const paint = () => {
      items.forEach((li, i) => { li.classList.toggle('on', on && i === cur); btns[i].setAttribute('aria-pressed', String(on && i === cur)); });
      dots.forEach((d, i) => (i === cur ? d.setAttribute('aria-current', 'true') : d.removeAttribute('aria-current')));
      centre();
    };
    const turn = (i: number) => { cur = (i + n) % n; on = true; paint(); };
    const stop = () => { clearInterval(timer); timer = 0; };

    btns.forEach((b, i) => b.addEventListener('click', () => {
      stop();
      if (swiped) return;
      if (on && i === cur) open(i); else turn(i);
    }));
    dots.forEach((d, i) => d.addEventListener('click', () => { stop(); turn(i); }));
    rl.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault(); stop();
      const forward = (e.key === 'ArrowLeft') === rtl();
      turn(cur + (forward ? 1 : -1));
      btns[cur].focus();
    });

    // A horizontal swipe moves along the rail; it is not a tap on the piece under the finger.
    let x0: number | null = null, swiped = false;
    rl.addEventListener('pointerdown', (e) => { x0 = e.clientX; swiped = false; stop(); });
    rl.addEventListener('pointerup', (e) => {
      if (x0 == null) return;
      const dx = e.clientX - x0; x0 = null;
      if (Math.abs(dx) < 40) return;
      swiped = true; setTimeout(() => (swiped = false), 60);
      turn(cur + ((dx > 0) === rtl() ? 1 : -1));
    });
    rl.addEventListener('pointercancel', () => (x0 = null));
    addEventListener('resize', centre);

    if (rl.hasAttribute('data-auto') && n > 1 && !calm()) {
      // Takes turns until the visitor touches it, and only while it is on screen.
      let seen = true;
      if ('IntersectionObserver' in window) new IntersectionObserver(([en]) => (seen = en.isIntersecting)).observe(rl);
      timer = window.setInterval(() => { if (seen && !dlg?.contains(document.activeElement)) turn(on ? cur + 1 : cur); }, 3200);
      rl.addEventListener('focusin', stop);
    }
    paint();

    // ── the close-up ──
    if (!dlg) return;
    const spin = $('.rl-spin', dlg)!, seg = $('.rl-seg', dlg)!, faces = $$<HTMLButtonElement>('[data-face]', seg);
    let opener: HTMLElement | null = null;
    const face = (back: boolean) => {
      back ? spin.setAttribute('data-b', '') : spin.removeAttribute('data-b');
      faces.forEach((f) => f.setAttribute('aria-pressed', String((f.dataset.face === 'b') === back)));
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); close(); return; }
      if (e.key !== 'Tab') return;
      const list = $$(FOCUSABLE, dlg).filter((x) => x.offsetParent !== null);
      if (!list.length) return;
      const first = list[0], last = list[list.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    };
    function open(i: number) {
      const li = items[i], x = $('.rl-x', li)!;
      dlg!.style.setProperty('--c', li.style.getPropertyValue('--c'));
      $('.rl-sf', dlg!)!.replaceChildren($('.rl-f', li)!.cloneNode(true));
      // The back picture was waiting unrendered; its copy here is what fetches it.
      const back = $('.rl-bk', x);
      $('.rl-sb', dlg!)!.replaceChildren(...(back ? Array.from(back.childNodes, (c) => c.cloneNode(true)) : []));
      seg.hidden = !back;
      face(false);
      $('.rl-dn', dlg!)!.textContent = $('h3', x)?.textContent ?? '';
      $('.rl-dd', dlg!)!.replaceChildren(...Array.from(x.children).filter((c) => c.tagName !== 'H3' && !c.classList.contains('rl-bk')).map((c) => c.cloneNode(true)));
      dlg!.dataset.name = $('h3', x)?.textContent ?? '';
      if (dlg!.parentElement !== document.body) document.body.appendChild(dlg!); // out of any transformed section
      opener = btns[i];
      dlg!.hidden = false;
      document.documentElement.style.overflow = 'hidden';
      addEventListener('keydown', onKey);
      $<HTMLButtonElement>('.rl-close', dlg!)!.focus();
    }
    function close(back = true) {
      dlg!.hidden = true;
      document.documentElement.style.overflow = '';
      removeEventListener('keydown', onKey);
      if (back) opener?.focus({ preventScroll: true });
    }
    $('.rl-close', dlg)!.addEventListener('click', () => close());
    dlg.addEventListener('click', (e) => { if (e.target === dlg) close(); });
    faces.forEach((f) => f.addEventListener('click', () => face(f.dataset.face === 'b')));
    $('[data-rl-order]', dlg)!.addEventListener('click', () => { const name = dlg.dataset.name ?? ''; close(false); order(name); });
  });
}

/** The centred look is the sharp one; the others step back. */
export function mountLooks() {
  $$('[data-looks]').forEach((root) => {
    const t = $('.lk-t', root)!, items = $$('.lk-i', t), dots = $$<HTMLButtonElement>('.lk-d button', root);
    if (items.length < 2) return;
    const mark = (k: number) => {
      items.forEach((x, i) => (i === k ? x.setAttribute('data-on', '') : x.removeAttribute('data-on')));
      dots.forEach((d, i) => (i === k ? d.setAttribute('aria-current', 'true') : d.removeAttribute('aria-current')));
    };
    if ('IntersectionObserver' in window) {
      const io = new IntersectionObserver((list) => {
        for (const en of list) if (en.isIntersecting) mark(items.indexOf(en.target as HTMLElement));
      }, { root: t, threshold: 0.6 });
      items.forEach((x) => io.observe(x));
    } else items.forEach((x) => x.setAttribute('data-on', ''));
    const go = (k: number) => items[k]?.scrollIntoView({ behavior: calm() ? 'auto' : 'smooth', inline: 'center', block: 'nearest' });
    dots.forEach((d, i) => d.addEventListener('click', () => go(i)));
    // A tap on a look at the side brings it to the middle.
    items.forEach((x, i) => x.addEventListener('click', () => { if (!x.hasAttribute('data-on')) go(i); }));
    t.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      const k = items.findIndex((x) => x.hasAttribute('data-on'));
      go(Math.max(0, Math.min(items.length - 1, k + ((e.key === 'ArrowLeft') === rtl() ? 1 : -1))));
    });
  });
}
