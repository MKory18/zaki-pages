// Runs only inside the editor's preview frame: the frame shows the same HTML the
// public route produces, so what the seller sees is what gets published.
const root = document.getElementById('lp-root')!;
const parentOrigin = location.origin;
const post = (m: object) => parent.postMessage(m, parentOrigin);
let selected = '';

const style = document.createElement('style');
style.textContent = `[data-sid]{position:relative;cursor:pointer;outline-offset:-2px}[data-sid]:hover{outline:2px dashed #6366f1aa}[data-sid][data-sel]{outline:2px solid #4f46e5}[data-edit]{cursor:text}[data-edit]:hover{background:#6366f122;border-radius:4px}[contenteditable=true]{outline:2px solid #4f46e5!important;background:#fff;color:#111;border-radius:4px}a,button,input,select,textarea{pointer-events:none}[data-edit],[data-sid]{pointer-events:auto}`;
document.head.appendChild(style);

function mark() {
  root.querySelectorAll('[data-sel]').forEach((x) => x.removeAttribute('data-sel'));
  if (selected) root.querySelector(`[data-sid="${CSS.escape(selected)}"]`)?.setAttribute('data-sel', '');
}

addEventListener('message', (ev) => {
  if (ev.origin !== parentOrigin) return;
  const m = ev.data;
  if (m?.type === 'render') {
    if (document.activeElement?.getAttribute('contenteditable') === 'true') return;
    const y = scrollY;
    root.innerHTML = m.html;
    (document.getElementById('lp-css') as HTMLStyleElement).textContent = m.css;
    (document.getElementById('lp-vars') as HTMLStyleElement).textContent = `:root{${m.vars}}`;
    document.body.dataset.t = m.treatment;
    scrollTo(0, y);
    mark();
  }
  if (m?.type === 'select') {
    selected = m.id; mark();
    if (m.scroll) root.querySelector(`[data-sid="${CSS.escape(selected)}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
});

document.addEventListener('click', (ev) => {
  ev.preventDefault();
  const t = ev.target as HTMLElement;
  const sec = t.closest<HTMLElement>('[data-sid]');
  if (sec) { selected = sec.dataset.sid!; mark(); post({ type: 'selected', id: selected }); }
  const ed = t.closest<HTMLElement>('[data-edit]');
  if (!ed || ed.isContentEditable) return;
  ed.setAttribute('contenteditable', 'true');
  ed.focus();
  const done = () => {
    ed.removeEventListener('blur', done);
    ed.removeAttribute('contenteditable');
    post({ type: 'edit', id: sec?.dataset.sid, path: ed.dataset.edit, value: ed.innerText.trim() });
  };
  ed.addEventListener('blur', done);
  ed.addEventListener('keydown', (k) => { if (k.key === 'Enter' && !k.shiftKey) { k.preventDefault(); ed.blur(); } });
}, true);

post({ type: 'ready' });
