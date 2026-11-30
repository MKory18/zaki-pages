// The clothes rail and the looks carousel. No library, no animation loop: classes, CSS transitions and a few Web Animations do the moving.
const $ = <T extends HTMLElement = HTMLElement>(s: string, r: ParentNode = document) => r.querySelector<T>(s);
const $$ = <T extends HTMLElement = HTMLElement>(s: string, r: ParentNode = document) => Array.from(r.querySelectorAll<T>(s));
const calm = () => matchMedia('(prefers-reduced-motion:reduce)').matches;
const rtl = () => document.documentElement.dir === 'rtl';
const FOCUSABLE = 'button:not([disabled]):not([hidden]),a[href],[tabindex]:not([tabindex="-1"])';

export interface RailPick { colour: string; size: string }
const two = (n: number) => String(n).padStart(2, '0');

/** `order(pick)`: the visitor wants this colour (and size); the page takes them to the order. */
export function mountRails(order: (pick: RailPick) => void) {
  $$('[data-rail]').forEach((rl) => {
    const track = $('.rl-t', rl)!, items = $$('.rl-i', rl), btns = items.map((li) => $<HTMLButtonElement>('.rl-p', li)!);
    const dots = $$<HTMLButtonElement>('.rl-dots button', rl.parentElement!);
    const dlg = $('.rl-dlg', rl.closest('.rail')!);
    // The studio rail names the piece in front under it, with its price and how far along the rail it is.
    const foot = $('.rl-ft', rl.parentElement!);
    const nameOf = (i: number) => $('.rl-x h3', items[i])?.textContent ?? '';
    const n = items.length;
    if (!n) return;
    const studio = !!foot;
    let cur = Math.floor((n - 1) / 2), on = false, timer = 0, shift = 0;

    const px = (name: string) => parseFloat(getComputedStyle(rl).getPropertyValue(name)) || 0;
    // Where the current piece sits once the slots settle, so the track can centre it on a narrow screen.
    const centre = () => {
      const slot = px('--slot'), wide = px('--gw') + 14, w = rl.clientWidth;
      const total = (n - 1) * slot + (on ? wide : slot);
      if (total <= w) { shift = 0; track.style.transform = ''; return; }
      const fromStart = cur * slot + (on ? wide : slot) / 2;
      const d = w / 2 - ((w - total) / 2 + fromStart);
      shift = rtl() ? -d : d;
      track.style.transform = `translateX(${shift}px)`;
    };
    const paint = () => {
      items.forEach((li, i) => { li.classList.toggle('on', on && i === cur); btns[i].setAttribute('aria-pressed', String(on && i === cur)); });
      dots.forEach((d, i) => (i === cur ? d.setAttribute('aria-current', 'true') : d.removeAttribute('aria-current')));
      if (foot) {
        // Until a piece is chosen the foot says how to use the rail; then it names the piece and its price.
        foot.toggleAttribute('data-on', on);
        rl.toggleAttribute('data-on', on);
        $('.rl-nm', foot)!.textContent = nameOf(cur);
        $('.rl-pr', foot)!.textContent = items[cur].dataset.pr ?? '';
        $('.rl-pg i', foot)?.style.setProperty('--p', String((cur + 1) / n));
      }
      centre();
    };
    const turn = (i: number) => { cur = (i + n) % n; on = true; paint(); };
    // The studio rack: a swipe slides it along and the pieces swing with the push; a chosen piece stays chosen.
    const kick = (dir: number) => {
      if (calm()) return;
      items.forEach((li) => { li.classList.remove('kick'); li.style.setProperty('--k', dir.toFixed(2)); void li.offsetWidth; li.classList.add('kick'); li.addEventListener('animationend', () => li.classList.remove('kick'), { once: true }); });
    };
    const slide = (i: number, dir: number) => { cur = Math.max(0, Math.min(n - 1, i)); paint(); kick(dir); };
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
    // On the studio rack the rail follows the finger, the pieces lean against the pull, and a flick carries on.
    let x0: number | null = null, swiped = false, held = false, lx = 0, lt = 0, v = 0;
    const lean = (deg: number) => rl.style.setProperty('--z', `${Math.max(-16, Math.min(16, deg)).toFixed(2)}deg`);
    rl.addEventListener('pointerdown', (e) => { x0 = lx = e.clientX; lt = e.timeStamp; v = 0; held = false; swiped = false; stop(); });
    rl.addEventListener('pointermove', (e) => {
      if (x0 == null || !studio || calm()) return;
      const dx = e.clientX - x0;
      if (!held && Math.abs(dx) > 8) { held = true; rl.classList.add('drag'); try { rl.setPointerCapture(e.pointerId); } catch { /* not ours */ } }
      if (!held) return;
      const dt = Math.max(1, e.timeStamp - lt);
      v = v * 0.6 + ((e.clientX - lx) / dt) * 0.4; lx = e.clientX; lt = e.timeStamp;
      // Past either end the rail gives a little, then stops.
      const atEnd = (dx > 0) === rtl() ? cur === n - 1 : cur === 0;
      track.style.transform = `translateX(${shift + (atEnd ? dx * 0.3 : dx)}px)`;
      lean(v * 14);
    });
    const release = (e: PointerEvent, cancel = false) => {
      if (x0 == null) return;
      const dx = e.clientX - x0; x0 = null;
      const wasHeld = held; held = false;
      rl.classList.remove('drag'); lean(0);
      if (cancel) { centre(); return; }
      if (Math.abs(dx) < 40 && !(wasHeld && Math.abs(v) > 0.5)) { if (wasHeld) { swiped = true; setTimeout(() => (swiped = false), 60); centre(); } return; }
      swiped = true; setTimeout(() => (swiped = false), 60);
      const fwd = (dx > 0) === rtl() ? 1 : -1;
      if (!studio) { turn(cur + fwd); return; }
      const steps = Math.max(1, Math.round(Math.abs(dx) / (px('--slot') || 100)) + (Math.abs(v) > 0.6 ? 1 : 0));
      slide(cur + fwd * steps, Math.sign(dx) * Math.min(2, 0.7 + Math.abs(v)));
    };
    rl.addEventListener('pointerup', (e) => release(e));
    rl.addEventListener('pointercancel', (e) => release(e, true));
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
    // The studio close-up's own parts; absent from the pastel one.
    const colours = $$<HTMLButtonElement>('.rl-cl [data-ci]', dlg), sizes = $$<HTMLButtonElement>('.rl-szp [data-size]', dlg);
    const sizeBox = $('.rl-sz', dlg), faceLine = $('.rl-fl', dlg), add = $<HTMLButtonElement>('.rl-add', dlg);
    let opener: HTMLElement | null = null, shown = 0, size = '', isBack = false, canTurn = false, ang = 0, inBag = 0;
    // The studio close-up turns the piece in 3D under the finger; the pastel one flips between two faces.
    const full = dlg.classList.contains('rl-full');
    const stage = $('.rl-st', dlg)!, core = $('.rl-core', dlg), bag = $('.rl-dbag', dlg);
    const ry = (a: number) => { ang = a; spin.style.setProperty('--ry', `${a}deg`); };
    const face = (back: boolean) => {
      isBack = back;
      back ? spin.setAttribute('data-b', '') : spin.removeAttribute('data-b');
      // The nearest whole turn that shows this face, so a spin carries on the way it was going.
      const base = Math.round((ang - (back ? 180 : 0)) / 360) * 360;
      ry(base + (back ? 180 : 0));
      faces.forEach((f) => f.setAttribute('aria-pressed', String((f.dataset.face === 'b') === back)));
      if (faceLine) faceLine.textContent = canTurn ? `${back ? 'خلف' : 'أمام'} · اسحب لتلفّها` : '';
    };
    const pickSize = (b: HTMLButtonElement | null) => {
      size = b?.dataset.size ?? '';
      sizes.forEach((x) => x.setAttribute('aria-checked', String(x === b)));
      if (sizeBox) { $('.rl-szn', sizeBox)!.textContent = b?.dataset.note ?? ''; $('.rl-sze', sizeBox)!.textContent = ''; sizeBox.removeAttribute('data-bad'); }
    };
    sizes.forEach((b) => b.addEventListener('click', () => pickSize(b)));
    colours.forEach((b) => b.addEventListener('click', () => fill(Number(b.dataset.ci))));

    // A sideways drag turns the piece with the finger and lets go onto the nearer face; a tap turns it round.
    let sx: number | null = null, sa = 0, spun = false;
    stage.addEventListener('pointerdown', (e) => { if (!(e.target as HTMLElement).closest('.rl-cl')) { sx = e.clientX; sa = ang; spun = false; } });
    stage.addEventListener('pointermove', (e) => {
      if (sx == null || !full || calm()) return;
      const dx = e.clientX - sx;
      if (!spun && Math.abs(dx) > 6) { spun = true; spin.classList.add('grab'); try { stage.setPointerCapture(e.pointerId); } catch { /* not ours */ } }
      if (!spun) return;
      // With no back to show, it only turns part way and springs back.
      ry(sa + (canTurn ? dx * 0.75 : Math.max(-48, Math.min(48, dx * 0.4))));
    });
    const letGo = (e: PointerEvent, cancel = false) => {
      if (sx == null) return;
      const dx = e.clientX - sx; sx = null;
      spin.classList.remove('grab');
      if (!spun) { if (!cancel && canTurn && (Math.abs(dx) >= 40 || spin.contains(e.target as Node))) face(!isBack); return; }
      spun = false;
      if (!canTurn || cancel) { ry(sa); return; }
      let to = Math.round(ang / 180) * 180;
      if (to === sa && Math.abs(dx) > 50) to = sa + Math.sign(dx) * 180;
      ang = to;
      face(Math.abs(Math.round(to / 180)) % 2 === 1);
    };
    stage.addEventListener('pointerup', (e) => letGo(e));
    stage.addEventListener('pointercancel', (e) => letGo(e, true));

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); close(); return; }
      if (e.key !== 'Tab') return;
      const list = $$(FOCUSABLE, dlg).filter((x) => x.offsetParent !== null);
      if (!list.length) return;
      const first = list[0], last = list[list.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    };
    /** Gives the studio piece a body: copies stacked a few pixels deep, and a shadow on the wall for each face. */
    function depth(front: HTMLElement, back: HTMLElement) {
      if (!core) return;
      const bare = (x: HTMLElement) => { const c = x.cloneNode(true) as HTMLElement; c.classList.remove('rl-dye', 'rl-old'); return c; };
      const layers: HTMLElement[] = [];
      // A hair smaller than the face, so no dark rim shows round it from the front.
      for (let z = -5; z <= 5; z += 1.25) { const c = bare(front); c.style.transform = `translateZ(${z}px) scale(.975)`; layers.push(c); }
      const shade = (x: HTMLElement, rear: boolean) => {
        const d = document.createElement('div');
        d.className = 'rl-shd';
        d.style.transform = `${rear ? 'rotateY(180deg) ' : ''}translateZ(-44px) translate(18px,28px)`;
        d.append(bare(x));
        return d;
      };
      core.replaceChildren(...layers, shade(front, false), shade(back, true));
    }
    /** The close-up shows piece `i`: its picture both ways, its name, price and place, its colour dot. */
    function fill(i: number) {
      // Another colour while the close-up is open pours in from the top over the one before, like dye.
      const dye = !dlg!.hidden && i !== shown && !calm();
      shown = i;
      const li = items[i], x = $('.rl-x', li)!;
      dlg!.style.setProperty('--c', li.style.getPropertyValue('--c'));
      const sf = $('.rl-sf', dlg!)!, fresh = $('.rl-f', li)!.cloneNode(true) as HTMLElement;
      // The piece on top is the one showing now (a quick second tap may leave an earlier pour underneath).
      const old = sf.lastElementChild as HTMLElement | null;
      if (dye && old) {
        old.classList.add('rl-old'); old.classList.remove('rl-dye'); fresh.classList.add('rl-dye');
        sf.replaceChildren(old, fresh);
        // A tab in the background may never end the animation, so the clean-up has a clock too.
        const done = () => { if (old.isConnected) old.remove(); fresh.classList.remove('rl-dye'); };
        fresh.addEventListener('animationend', done, { once: true });
        setTimeout(done, 1000);
      } else sf.replaceChildren(fresh);
      // The back picture was waiting unrendered; its copy here is what fetches it.
      const back = $('.rl-bk', x);
      const sb = $('.rl-sb', dlg!)!;
      sb.replaceChildren(...(back ? Array.from(back.childNodes, (c) => c.cloneNode(true)) : []));
      // A drawn piece looks the same from behind, so the studio turns it all the way round too.
      const drawn = full && !back && !!$('.gm', fresh);
      if (drawn) { const c = fresh.cloneNode(true) as HTMLElement; c.classList.remove('rl-dye'); sb.replaceChildren(c); }
      canTurn = !!back || drawn;
      if (full) depth(fresh, (sb.firstElementChild as HTMLElement | null) ?? fresh);
      seg.hidden = !canTurn;
      face(false);
      $('.rl-dn', dlg!)!.textContent = $('h3', x)?.textContent ?? '';
      $('.rl-dd', dlg!)!.replaceChildren(...Array.from(x.children).filter((c) => c.tagName !== 'H3' && !c.classList.contains('rl-bk')).map((c) => c.cloneNode(true)));
      dlg!.dataset.name = $('h3', x)?.textContent ?? '';
      const ix = $('.rl-ix', dlg!), dp = $('.rl-dp', dlg!), cn = $('.rl-cn', dlg!);
      if (ix) ix.textContent = two(i + 1);
      if (dp) dp.textContent = li.dataset.pr ?? '';
      colours.forEach((b) => b.setAttribute('aria-checked', String(Number(b.dataset.ci) === i)));
      if (cn) cn.textContent = dlg!.dataset.name;
    }
    /** Centre and size of `a` relative to `b`, as a move-and-scale that takes `b` onto `a`. */
    const onto = (a: DOMRect, b: DOMRect) => `translate(${a.left + a.width / 2 - (b.left + b.width / 2)}px,${a.top + a.height / 2 - (b.top + b.height / 2)}px) scale(${a.width / b.width})`;
    function open(i: number) {
      const from = $('.rl-f', items[i])!.getBoundingClientRect();
      ang = 0;
      fill(i);
      // A single size is chosen for them; otherwise they choose, every time the close-up opens.
      pickSize(sizes.length === 1 ? sizes[0] : null);
      if (add) { add.removeAttribute('data-busy'); add.disabled = false; }
      if (dlg!.parentElement !== document.body) document.body.appendChild(dlg!); // out of any transformed section
      opener = btns[i];
      dlg!.hidden = false;
      document.documentElement.style.overflow = 'hidden';
      addEventListener('keydown', onKey);
      $<HTMLButtonElement>('.rl-close', dlg!)!.focus({ preventScroll: true });
      // The piece lifts off the rack and travels to the close-up, turning to face you on the way.
      if (full && !calm() && from.width) {
        const to = $('.rl-sf', dlg!)!.getBoundingClientRect();
        if (to.width) spin.animate([{ transform: `${onto(from, to)} rotateY(-20deg)` }, { transform: 'rotateY(0deg)' }], { duration: 800, easing: 'cubic-bezier(.2,.85,.25,1.04)' });
      }
    }
    function close(back = true) {
      const done = () => {
        dlg!.hidden = true;
        dlg!.getAnimations({ subtree: true }).forEach((a) => a.cancel());
        document.documentElement.style.overflow = '';
        removeEventListener('keydown', onKey);
        if (back) opener?.focus({ preventScroll: true });
      };
      // Back to the rack: the chosen colour is the one in front there, and the piece flies home to it.
      if (!back || !full || calm()) { if (back && full) turn(shown); done(); return; }
      const same = shown === cur && on;
      if (!same) turn(shown);
      const from = $('.rl-sf', dlg!)!.getBoundingClientRect(), home = $('.rl-f', items[shown])!.getBoundingClientRect();
      const ui = Array.from($('.rl-dc', dlg!)!.children).filter((c) => c !== stage) as HTMLElement[];
      const t = { duration: 520, easing: 'cubic-bezier(.45,0,.2,1)', fill: 'forwards' as const };
      ui.concat($$('.rl-rope,.rl-sh,.rl-cl', stage)).forEach((el) => el.animate([{ opacity: 1 }, { opacity: 0 }], { ...t, duration: 260 }));
      dlg!.animate([{ backgroundColor: 'rgba(244,240,234,1)' }, { backgroundColor: 'rgba(244,240,234,0)' }], t);
      if (same && home.width) spin.animate([{ transform: `rotateY(${ang}deg)` }, { transform: `${onto(home, from)} rotateY(0deg)` }], t);
      else spin.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(.6)' }], t);
      let ended = false;
      const end = () => { if (!ended) { ended = true; done(); } };
      setTimeout(end, 560);
    }
    $('.rl-close', dlg)!.addEventListener('click', () => close());
    dlg.addEventListener('click', (e) => { if (e.target === dlg) close(); });
    faces.forEach((f) => f.addEventListener('click', () => face(f.dataset.face === 'b')));
    const go = () => { const pick = { colour: dlg.dataset.name ?? '', size }; close(false); order(pick); };
    /** A small copy of the piece arcs up into the bag, which bumps and counts it. */
    const toBag = () => new Promise<void>((res) => {
      const src = $('.rl-sf', dlg)!, piece = src.lastElementChild;
      if (!bag || !piece) { res(); return; }
      const a = src.getBoundingClientRect(), b = bag.getBoundingClientRect();
      const fly = document.createElement('div');
      fly.className = 'rl-fly';
      fly.append(piece.cloneNode(true));
      Object.assign(fly.style, { left: `${a.left}px`, top: `${a.top}px`, width: `${a.width}px` });
      fly.style.setProperty('--c', dlg.style.getPropertyValue('--c')); // a drawn piece takes its colour from the close-up
      document.body.append(fly);
      const k = 30 / a.width, tx = b.left + b.width / 2 - a.left - (a.width * k) / 2, ty = b.top + b.height / 2 - a.top - (a.height * k) / 2;
      let ok = false;
      const land = () => {
        if (ok) return; ok = true;
        fly.remove();
        inBag += 1;
        bag.dataset.n = String(inBag);
        $('.rl-cnt', bag)!.textContent = String(inBag);
        bag.classList.remove('bump'); void bag.offsetWidth; bag.classList.add('bump');
        res();
      };
      fly.animate([
        { transform: 'translate(0,0) scale(1)', opacity: 1 },
        { transform: `translate(${tx * 0.35}px,${ty * 0.35 - 40}px) scale(${(1 + k) / 2.4}) rotate(-6deg)`, opacity: 1, offset: 0.45 },
        { transform: `translate(${tx}px,${ty}px) scale(${k}) rotate(-12deg)`, opacity: 0.4 },
      ], { duration: 760, easing: 'cubic-bezier(.55,0,.25,1)', fill: 'forwards' }).finished.then(land, land);
      setTimeout(land, 900);
    });
    $('[data-rl-order]', dlg)!.addEventListener('click', () => {
      if (!add) { go(); return; }
      if (add.disabled) return;
      if (sizes.length && !size && sizeBox) {
        $('.rl-sze', sizeBox)!.textContent = 'اختار المقاس';
        sizeBox.removeAttribute('data-bad'); void sizeBox.offsetWidth; sizeBox.setAttribute('data-bad', '');
        sizes[0].focus();
        return;
      }
      // A beat of «Adding…» while the piece drops into the bag, then «✓»; none when the visitor asked for less motion.
      if (calm()) { go(); return; }
      const label = $('.rl-al', add)!, was = label.textContent;
      add.disabled = true; add.setAttribute('data-busy', ''); label.textContent = 'لحظة…';
      setTimeout(() => toBag().then(() => {
        label.textContent = '✓ تم';
        setTimeout(() => { label.textContent = was; go(); }, 600);
      }), 180);
    });
    // Arrow keys on the colours move between them, as a radio group does.
    $('.rl-cl', dlg)?.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      e.preventDefault();
      fill((shown + (e.key === 'ArrowDown' ? 1 : -1) + n) % n);
      colours[shown]?.focus();
    });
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
