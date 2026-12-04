import { useCallback, useEffect, useRef, useState } from 'react';
import { DndContext, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core';
import { SortableContext, arrayMove, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { ArrowRight, Check, CheckCircle2, Clock, Copy, Eye, EyeOff, FlaskConical, GripVertical, History, Lock, Monitor, Paintbrush, PencilLine, Plus, Redo2, Smartphone, Tablet, Trash2, TriangleAlert, Undo2, X } from 'lucide-react';
import { ApiError, api, fmt, navigate, when } from './api.ts';
import { FIELDS, HINT } from './meta.ts';
import { Field, FieldControl, ImageInput, Toggle } from './Fields.tsx';
import { LOCKED_SECTIONS, SECTION_LABEL, SECTION_TYPES, SINGLETON, newSection, type PageContent, type Section, type SectionType } from '../../src/shared/sections.ts';
import { DESIGNS } from '../../src/shared/designs.ts';
import { hintDefault, hintPlaceOf, isExampleKey, isHintKey } from '../../src/shared/form-hints.ts';
import { themeSchema } from '../../src/shared/sections.ts';
import { ThemePanel, WeightChip } from './ThemePanel.tsx';
import { SECTION_ICON, StylePanel } from './StylePanel.tsx';
import { PageAssistant, type PageAi } from './PageAssistant.tsx';
import type { OmsProduct } from '../../src/shared/oms-types.ts';

type Save = 'saved' | 'dirty' | 'saving' | 'error' | 'conflict';
interface Detail { id: string; slug: string; name: string; productId: string | null; showHiddenOffers?: boolean; status: string; publishAt: number | null; publishedAt: number | null; hasUnpublished: boolean; rev: number; content: PageContent; experiment: { id: string; split: number; content: PageContent } | null }

const WIDTHS = { mobile: 390, tablet: 768, desktop: 1200 } as const;

function setPath(obj: any, path: string, value: unknown): any {
  const [head, ...rest] = path.split('.');
  const key: any = /^\d+$/.test(head) ? Number(head) : head;
  const clone = Array.isArray(obj) ? [...obj] : { ...obj };
  clone[key] = rest.length ? setPath(obj?.[key], rest.join('.'), value) : value;
  return clone;
}

function Row({ s, active, onSelect, onToggle, onDelete }: { s: Section; active: boolean; onSelect: () => void; onToggle: () => void; onDelete: () => void }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: s.id });
  const locked = LOCKED_SECTIONS.has(s.type);
  return (
    <div ref={setNodeRef} style={{ transform: CSS.Transform.toString(transform), transition, zIndex: isDragging ? 5 : undefined }} className={`sec-row ${active ? 'active' : ''} ${s.enabled ? '' : 'off'} ${isDragging ? 'drag' : ''}`}>
      <button type="button" className="grip" aria-label="اسحب لتغيير الترتيب" {...attributes} {...listeners}><GripVertical size={15} /></button>
      <button type="button" className="sec-name" onClick={onSelect}><span className="sec-ic">{(() => { const I = SECTION_ICON[s.type]; return <I size={15} />; })()}</span><b>{SECTION_LABEL[s.type]}</b>{!s.enabled && <small>مخفي</small>}</button>
      {locked ? <span className="sec-lock" title="قسم أساسي"><Lock size={13} /></span> : <>
        <button type="button" className="icon-btn" aria-label={s.enabled ? 'إخفاء' : 'إظهار'} onClick={onToggle}>{s.enabled ? <Eye size={14} /> : <EyeOff size={14} />}</button>
        <button type="button" className="icon-btn" aria-label="حذف" onClick={onDelete}><Trash2 size={14} /></button></>}
    </div>
  );
}

const CATEGORIES = [...new Set(DESIGNS.map((d) => d.category))];

/** Designs by kind of product: a handful at a time, so the finer controls stay within reach. */
function DesignGrid({ current, onPick }: { current: string; onPick: (id: string) => void }) {
  const [cat, setCat] = useState(() => DESIGNS.find((d) => d.id === current)?.category ?? CATEGORIES[0]);
  return <>
    <div className="cat-chips">{CATEGORIES.map((c) => <button key={c} type="button" className={cat === c ? 'on' : ''} onClick={() => setCat(c)}>{c}</button>)}</div>
    <div className="designs">{DESIGNS.filter((d) => d.category === cat).map((d) => (
    <button type="button" key={d.id} className={`design ${current === d.id ? 'on' : ''}`} onClick={() => onPick(d.id)}>
      <span className="design-frame"><iframe title={d.name} loading="lazy" src={`/admin-api/design-preview/${d.id}`} tabIndex={-1} /></span>
      <span className="design-name">{d.name}{current === d.id && <Check size={13} />}</span>
    </button>))}</div>
  </>;
}

export function Editor({ id, canPublish }: { id: string; canPublish: boolean }) {
  const [page, setPage] = useState<Detail | null>(null);
  const [loadErr, setLoadErr] = useState('');
  const [doc, setDoc] = useState<PageContent | null>(null);
  const [variant, setVariant] = useState<'a' | 'b'>('a');
  const [sel, setSel] = useState('');
  const [tab, setTab] = useState<'sections' | 'design' | 'page'>('sections');
  const [save, setSave] = useState<Save>('saved');
  const [problem, setProblem] = useState('');
  const [device, setDevice] = useState<keyof typeof WIDTHS>('mobile');
  const [adding, setAdding] = useState(false);
  const [modal, setModal] = useState<'' | 'history' | 'publish'>('');
  const [products, setProducts] = useState<OmsProduct[]>([]);
  const [toast, setToast] = useState('');
  const [insp, setInsp] = useState<'content' | 'style'>('content');

  const frame = useRef<HTMLIFrameElement>(null);
  const frameReady = useRef(false);
  const rev = useRef(0);
  const docRef = useRef<PageContent | null>(null);
  const variantRef = useRef<'a' | 'b'>('a');
  const past = useRef<PageContent[]>([]);
  const future = useRef<PageContent[]>([]);
  const lastPush = useRef(0);
  const saveTimer = useRef(0);
  const renderTimer = useRef(0);
  const saving = useRef<Promise<void> | null>(null);
  const dirty = useRef(false);
  const [, force] = useState(0);

  const flash = (m: string) => { setToast(m); setTimeout(() => setToast(''), 2600); };

  const load = useCallback(async () => {
    try {
      const d = await api<Detail>(`/pages/${id}`);
      setPage(d); rev.current = d.rev;
      const c = variantRef.current === 'b' && d.experiment ? d.experiment.content : d.content;
      setDoc(c); docRef.current = c; past.current = []; future.current = []; dirty.current = false;
      setSave('saved'); setProblem('');
    } catch (e) { setLoadErr((e as Error).message); }
  }, [id]);
  useEffect(() => { load(); api('/products').then((r) => setProducts(r.products)).catch(() => {}); }, [load]);

  const renderNow = useCallback(async () => {
    const c = docRef.current;
    if (!c || !frameReady.current) return;
    try {
      const r = await api(`/pages/${id}/render`, 'POST', c);
      frame.current?.contentWindow?.postMessage({ type: 'render', ...r }, location.origin);
      setProblem((p) => (save === 'error' ? p : ''));
    } catch (e) { if (e instanceof ApiError && e.status === 400) setProblem(e.message); }
  }, [id, save]);

  const persist = useCallback((): Promise<void> => {
    if (saving.current) return saving.current.then(() => persist());
    if (!dirty.current || !docRef.current) return Promise.resolve();
    const content = docRef.current;
    dirty.current = false;
    setSave('saving');
    const run = (async () => {
      try {
        if (variantRef.current === 'b') await api(`/pages/${id}/experiment`, 'PUT', { content });
        else { const r = await api<{ rev: number }>(`/pages/${id}/draft`, 'PUT', { content, baseRev: rev.current }); rev.current = r.rev; }
        setProblem(''); setSave(dirty.current ? 'dirty' : 'saved');
      } catch (e) {
        dirty.current = true;
        if (e instanceof ApiError && e.code === 'CONFLICT') setSave('conflict');
        else { setSave('error'); setProblem((e as Error).message); }
      } finally { saving.current = null; }
    })();
    saving.current = run;
    return run;
  }, [id]);

  const commit = useCallback((next: PageContent, coalesce = true) => {
    const prev = docRef.current!;
    if (!coalesce || Date.now() - lastPush.current > 700) { past.current = [...past.current.slice(-60), prev]; future.current = []; }
    lastPush.current = Date.now();
    docRef.current = next; setDoc(next);
    dirty.current = true; setSave('dirty');
    clearTimeout(renderTimer.current); renderTimer.current = window.setTimeout(renderNow, 120);
    clearTimeout(saveTimer.current); saveTimer.current = window.setTimeout(persist, 800);
  }, [persist, renderNow]);

  const undo = () => { const p = past.current.pop(); if (!p) return; future.current.push(docRef.current!); docRef.current = p; setDoc(p); dirty.current = true; setSave('dirty'); renderNow(); clearTimeout(saveTimer.current); saveTimer.current = window.setTimeout(persist, 800); force((x) => x + 1); };
  const redo = () => { const n = future.current.pop(); if (!n) return; past.current.push(docRef.current!); docRef.current = n; setDoc(n); dirty.current = true; setSave('dirty'); renderNow(); clearTimeout(saveTimer.current); saveTimer.current = window.setTimeout(persist, 800); force((x) => x + 1); };

  useEffect(() => {
    const onMsg = (ev: MessageEvent) => {
      if (ev.origin !== location.origin || ev.source !== frame.current?.contentWindow) return;
      const m = ev.data;
      if (m?.type === 'ready') { frameReady.current = true; renderNow(); }
      if (m?.type === 'selected') { setSel(m.id); setTab('sections'); }
      if (m?.type === 'edit' && docRef.current) {
        const c = docRef.current;
        const s = c.sections.find((x) => x.id === m.id);
        if (!s) return;
        const current = String(m.path.split('.').reduce((o: any, k: string) => o?.[k], s) ?? '').replace(/<[^>]*>/g, '');
        if (current.trim() === m.value) return;
        commit({ ...c, sections: c.sections.map((x) => (x.id === m.id ? setPath(x, m.path, m.value) : x)) }, false);
      }
    };
    addEventListener('message', onMsg);
    const onLeave = (e: BeforeUnloadEvent) => { if (dirty.current) e.preventDefault(); };
    addEventListener('beforeunload', onLeave);
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || (e.target as HTMLElement).isContentEditable) return;
      if (e.key === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); }
      if (e.key === 'y') { e.preventDefault(); redo(); }
    };
    addEventListener('keydown', onKey);
    return () => { removeEventListener('message', onMsg); removeEventListener('beforeunload', onLeave); removeEventListener('keydown', onKey); };
  });

  useEffect(() => { frame.current?.contentWindow?.postMessage({ type: 'select', id: sel, scroll: true }, location.origin); }, [sel]);

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }));
  if (loadErr) return <div className="center-msg">{loadErr}</div>;
  if (!page || !doc) return <div className="center-msg"><div className="spinner" /></div>;

  const product = products.find((p) => p.id === page.productId);
  const images = product?.images ?? [];
  const current = doc.sections.find((s) => s.id === sel);
  const formSec = doc.sections.find((s) => s.type === 'form');
  const patchSection = (sid: string, fn: (s: Section) => Section) => commit({ ...doc, sections: doc.sections.map((s) => (s.id === sid ? fn(s) : s)) });
  const onDrag = (e: DragEndEvent) => {
    if (!e.over || e.active.id === e.over.id) return;
    const from = doc.sections.findIndex((s) => s.id === e.active.id), to = doc.sections.findIndex((s) => s.id === e.over!.id);
    commit({ ...doc, sections: arrayMove(doc.sections, from, to) }, false);
  };
  const addable = SECTION_TYPES.filter((t) => !SINGLETON.has(t) || !doc.sections.some((s) => s.type === t));
  const addSection = (t: SectionType) => {
    const s = newSection(t);
    const at = Math.max(0, doc.sections.findIndex((x) => x.type === 'form'));
    const sections = [...doc.sections]; sections.splice(at, 0, s);
    commit({ ...doc, sections }, false); setSel(s.id); setAdding(false);
  };

  const publish = async () => {
    await persist();
    if (dirty.current) { flash('أصلح المشكلة أولًا'); return; }
    try { await api(`/pages/${id}/publish`, 'POST'); await load(); flash('تم نشر التعديلات'); setModal(''); }
    catch (e) { setProblem((e as Error).message); setModal(''); }
  };
  const publicUrl = `${location.origin}/lp/${page.slug}`;
  const switchVariant = async (v: 'a' | 'b') => {
    await persist();
    variantRef.current = v; setVariant(v);
    await load(); renderNow();
  };

  const statusLabel = page.status === 'published' ? (page.hasUnpublished || dirty.current ? 'تعديلات غير منشورة' : 'منشورة') : page.status === 'paused' ? 'موقوفة' : 'مسودة';
  const saveLabel = { saved: 'محفوظ', dirty: 'تعديلات…', saving: 'جارٍ الحفظ…', error: 'لم يُحفظ', conflict: 'تعارض' }[save];

  return (
    <div className="editor">
      <header className="ed-top">
        <button type="button" className="icon-btn" aria-label="رجوع" onClick={async () => { await persist(); navigate('/'); }}><ArrowRight size={18} /></button>
        <div className="ed-title"><b>{page.name}</b><span className={`pill ${page.status}`}>{statusLabel}</span></div>
        <WeightChip id={id} tick={save === 'saved' ? JSON.stringify(doc) : 'wait'} />
        <span className={`save ${save}`}>{save === 'saved' && <CheckCircle2 size={14} />}{(save === 'error' || save === 'conflict') && <TriangleAlert size={14} />}{saveLabel}</span>
        <div className="ed-mid">
          <button type="button" className="icon-btn" aria-label="تراجع" disabled={!past.current.length} onClick={undo}><Undo2 size={16} /></button>
          <button type="button" className="icon-btn" aria-label="إعادة" disabled={!future.current.length} onClick={redo}><Redo2 size={16} /></button>
          <span className="sep" />
          {(['mobile', 'tablet', 'desktop'] as const).map((d) => <button key={d} type="button" className={`icon-btn ${device === d ? 'on' : ''}`} aria-label={d} aria-pressed={device === d} onClick={() => setDevice(d)}>{d === 'mobile' ? <Smartphone size={16} /> : d === 'tablet' ? <Tablet size={16} /> : <Monitor size={16} />}</button>)}
          {page.experiment && <><span className="sep" /><div className="seg"><button type="button" className={variant === 'a' ? 'on' : ''} onClick={() => switchVariant('a')}>النسخة A</button><button type="button" className={variant === 'b' ? 'on' : ''} onClick={() => switchVariant('b')}>النسخة B</button></div></>}
        </div>
        <div className="ed-act">
          {formSec && <PageAssistant value={formSec as PageAi}
            onPatch={(patch, note) => { patchSection(formSec.id, (s) => ({ ...s, ...patch }) as Section); if (note) flash(note); }}
            onTest={() => setTimeout(async () => { await persist(); navigate(`/assistant?test=${id}`); }, 50)}
            onProduct={page.productId ? () => setTimeout(async () => { await persist(); navigate(`/products?id=${page.productId}`); }, 50) : null} />}
          <button type="button" className="btn ghost" onClick={() => setModal('history')}><History size={15} /> السجل</button>
          <button type="button" className="btn ghost" onClick={async () => { await persist(); const r = await api(`/pages/${id}/preview-token`, 'POST'); open(r.url, '_blank', 'noopener'); }}><Eye size={15} /> معاينة</button>
          <button type="button" className="btn primary" disabled={variant === 'b' || !canPublish} title={!canPublish ? 'النشر للناشر أو المالك' : variant === 'b' ? 'النسخة B تتحدث مباشرة أثناء التجربة' : ''} onClick={() => setModal('publish')}>نشر</button>
        </div>
      </header>
      {save === 'conflict' && <div className="banner warn"><span>الصفحة تعدّلت من نافذة أخرى. حمّل آخر نسخة حتى ما تمسح تعديلات غيرك.</span><button type="button" className="btn small" onClick={load}>حمّل آخر نسخة</button></div>}
      {problem && save !== 'conflict' && <div className="banner err"><span>{problem}</span><button type="button" className="icon-btn" aria-label="إغلاق" onClick={() => setProblem('')}>×</button></div>}

      <div className="ed-body">
        <aside className="ed-left">
          <div className="tabs" role="tablist">
            {([['sections', 'الأقسام'], ['design', 'التصميم'], ['page', 'الصفحة']] as const).map(([k, l]) => <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}</button>)}
          </div>
          <div className="pane">
            {tab === 'sections' && <>
              <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDrag}>
                <SortableContext items={doc.sections.map((s) => s.id)} strategy={verticalListSortingStrategy}>
                  {doc.sections.map((s) => <Row key={s.id} s={s} active={sel === s.id} onSelect={() => setSel(s.id)} onToggle={() => patchSection(s.id, (x) => ({ ...x, enabled: !x.enabled }))} onDelete={() => { commit({ ...doc, sections: doc.sections.filter((x) => x.id !== s.id) }, false); if (sel === s.id) setSel(''); }} />)}
                </SortableContext>
              </DndContext>
              <button type="button" className="btn ghost full" onClick={() => setAdding((a) => !a)}><Plus size={15} /> إضافة قسم</button>
              {adding && <div className="add-grid">{addable.map((t) => <button type="button" key={t} onClick={() => addSection(t)}><b>{SECTION_LABEL[t]}</b><small>{HINT[t]}</small></button>)}</div>}
            </>}
            {tab === 'design' && <>
              <Field label="التصميم" hint="تبديل التصميم يبقي كل كلامك وأقسامك، ويرجّع الألوان والخطوط لتبعه"><DesignGrid current={doc.theme.design} onPick={(d) => { const x = DESIGNS.find((y) => y.id === d)!; commit({ ...doc, theme: themeSchema.parse({ ...x.theme, design: d }) }, false); }} /></Field>
              <ThemePanel theme={doc.theme} onChange={(t) => commit({ ...doc, theme: t })} />
            </>}
            {tab === 'page' && <PagePanel canPublish={canPublish} page={page} doc={doc} products={products} commit={commit} reload={load} flash={flash} publicUrl={publicUrl} />}
          </div>
        </aside>

        <main className="ed-stage">
          <div className={`device d-${device}`} style={{ width: Math.min(WIDTHS[device], 1200) }}>
            <iframe ref={frame} title="معاينة الصفحة" src={`/admin-api/pages/${id}/frame`} />
          </div>
        </main>

        <aside className="ed-right">
          {current ? <div className="insp" key={current.id}>
            <div className="insp-h">
              <span className="insp-ic">{(() => { const I = SECTION_ICON[current.type]; return <I size={18} />; })()}</span>
              <div><h3>{SECTION_LABEL[current.type]}</h3><small>{HINT[current.type]}</small></div>
              <button type="button" className="icon-btn" aria-label="إغلاق" onClick={() => setSel('')}><X size={16} /></button>
            </div>
            {current.type !== 'thankyou' && current.type !== 'sticky' && <div className="insp-tabs" role="tablist">
              <button type="button" role="tab" aria-selected={insp === 'content'} className={insp === 'content' ? 'on' : ''} onClick={() => setInsp('content')}><PencilLine size={14} /> المحتوى</button>
              <button type="button" role="tab" aria-selected={insp === 'style'} className={insp === 'style' ? 'on' : ''} onClick={() => setInsp('style')}><Paintbrush size={14} /> التنسيق</button>
            </div>}
            <div className="pane">
              {(insp === 'content' || current.type === 'thankyou' || current.type === 'sticky') ? <>
                {current.type === 'offers' && <p className="note">الأسعار والكميات تأتي من نظام الطلبات، وتتغير هناك فقط.</p>}
                {FIELDS[current.type].filter((f) => !(current.type === 'form' && isHintKey(f.k) && (isExampleKey(f.k) ? current.examples === false : hintPlaceOf(current) === 'hidden'))).map((f) => {
                  // «إرشادات الخانات»: a text nobody edited yet shows the product country's default, the one the page shows;
                  // where the hints go reads the old switch on a page saved before the choice existed.
                  const own = (current as any)[f.k];
                  const form = current.type === 'form' ? current : null;
                  const value = form && f.k === 'hintPlace' ? hintPlaceOf(form)
                    : own === undefined && form && isHintKey(f.k) ? hintDefault(f.k, product?.country, form.hintPlace !== undefined) : own;
                  // Choosing where the hints go keeps the old switch in step, so «مخفي» is hidden everywhere it is read.
                  const patch = (v: unknown) => (f.k === 'hintPlace' ? { hintPlace: v, hints: v !== 'hidden' } : { [f.k]: v });
                  return <FieldControl key={f.k} f={f} value={value} images={images} onChange={(v) => patchSection(current.id, (s) => ({ ...s, ...patch(v) }) as Section)} />;
                })}
              </> : <StylePanel look={current.look} hasButton={['hero', 'form', 'offers', 'urgency', 'quiz', 'rail'].includes(current.type)} onChange={(look) => patchSection(current.id, (s) => ({ ...s, look }))} />}
            </div>
          </div> : <div className="empty-side"><span className="es-ic"><PencilLine size={22} /></span><b>اختر قسم لتعدّله</b><p>من القائمة، أو اكبس عليه بالمعاينة.</p><p className="hint">النصوص فيك تكتبها مباشرة فوق المعاينة.</p></div>}
        </aside>
      </div>

      {modal === 'publish' && <PublishModal page={page} onClose={() => setModal('')} onPublish={publish} reload={load} flash={flash} persist={persist} />}
      {modal === 'history' && <HistoryModal id={id} onClose={() => setModal('')} onRestore={async () => { await load(); frame.current?.contentWindow?.location.reload(); flash('تم استرجاع النسخة كمسودة. انشرها حتى تظهر للزوار.'); setModal(''); }} />}
      {toast && <div className="toast" role="status">{toast}</div>}
    </div>
  );
}

function PagePanel({ page, doc, products, commit, reload, flash, publicUrl, canPublish }: { page: Detail; doc: PageContent; products: OmsProduct[]; commit: (c: PageContent) => void; reload: () => Promise<void>; flash: (m: string) => void; publicUrl: string; canPublish: boolean }) {
  const [name, setName] = useState(page.name);
  const [slug, setSlug] = useState(page.slug);
  const [err, setErr] = useState('');
  const [exp, setExp] = useState<any>(null);
  const saveSetting = async (body: object) => {
    setErr('');
    try { await api(`/pages/${page.id}/settings`, 'PATCH', body); await reload(); flash('تم الحفظ'); } catch (e) { setErr((e as Error).message); }
  };
  useEffect(() => { api(`/pages/${page.id}/experiment`).then((r) => setExp(r.experiment)).catch(() => {}); }, [page.id, page.experiment?.id]);
  const seo = doc.seo;
  const setSeo = (k: string, v: unknown) => commit({ ...doc, seo: { ...seo, [k]: v } });
  return <>
    {page.status === 'published' && <div className="link-box"><a href={publicUrl} target="_blank" rel="noreferrer" dir="ltr">{publicUrl.replace(/^https?:\/\//, '')}</a><button type="button" className="icon-btn" aria-label="نسخ الرابط" onClick={() => { navigator.clipboard.writeText(publicUrl); flash('تم نسخ الرابط'); }}><Copy size={14} /></button></div>}
    <Field label="اسم الصفحة"><input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} onBlur={() => name !== page.name && name.trim() && saveSetting({ name })} /></Field>
    <Field label="الرابط" hint="الرابط القديم يتحول تلقائيًا للجديد ويحتفظ برموز الحملات"><input dir="ltr" value={slug} maxLength={60} onChange={(e) => setSlug(e.target.value.toLowerCase())} onBlur={() => slug !== page.slug && saveSetting({ slug })} /></Field>
    <Field label="المنتج (من نظام الطلبات)"><select value={page.productId ?? ''} onChange={(e) => saveSetting({ productId: e.target.value || null })}><option value="">بدون منتج</option>{products.map((p) => <option key={p.id} value={p.id} disabled={p.status !== 'ACTIVE' || !p.storeActive}>{p.name} — {p.storeName}</option>)}</select></Field>
    <div className="field"><Toggle on={!!page.showHiddenOffers} onChange={(v) => saveSetting({ showHiddenOffers: v })} label="إظهار العرض المخفي (2 + 1 مجاناً)" /><p className="hint">العرض المخفي ما بيبيّن بالصفحة إلا إذا فعّلت هالزر. البوت بيستعمله بس مع الزبون اللي اشتكى من السعر.</p></div>
    {err && <p className="err-text">{err}</p>}
    <h4>محركات البحث والمشاركة</h4>
    <Field label={`العنوان (${seo.title.length}/70)`}><input value={seo.title} maxLength={70} onChange={(e) => setSeo('title', e.target.value)} /></Field>
    <Field label={`الوصف (${seo.description.length}/170)`}><textarea rows={2} value={seo.description} maxLength={170} onChange={(e) => setSeo('description', e.target.value)} /></Field>
    <Field label="صورة المشاركة"><ImageInput value={seo.image} onChange={(v) => setSeo('image', v)} /></Field>
    <OgCheck pageId={page.id} image={seo.image} productId={page.productId} />
    <div className="field"><Toggle on={seo.noindex} onChange={(v) => setSeo('noindex', v)} label="إخفاء عن محركات البحث" /></div>
    <h4><FlaskConical size={14} /> تجربة A/B</h4>
    {!exp ? <button type="button" className="btn ghost full" disabled={page.status !== 'published'} onClick={async () => { try { await api(`/pages/${page.id}/experiment`, 'POST'); await reload(); flash('بدأت التجربة. عدّل النسخة B من الشريط العلوي.'); } catch (e) { setErr((e as Error).message); } }}>ابدأ تجربة</button>
      : <div className="exp">
        <table><thead><tr><th /><th>زيارات</th><th>طلبات</th><th>تحويل</th></tr></thead><tbody>
          {(['a', 'b'] as const).map((v) => <tr key={v}><th>{v.toUpperCase()}</th><td>{fmt(exp[v].views)}</td><td>{fmt(exp[v].orders)}</td><td>{exp[v].views ? fmt((exp[v].orders / exp[v].views) * 100) : 0}%</td></tr>)}
        </tbody></table>
        <p className="hint">{exp.confident ? `النسخة ${exp.leader.toUpperCase()} متقدمة بفرق موثوق إحصائيًا.` : 'الفرق غير محسوم بعد (يلزم 100 زيارة لكل نسخة على الأقل).'}</p>
        <Field label={`نسبة زوار B: ${exp.split}%`}><input type="range" min={5} max={95} step={5} defaultValue={exp.split} onChange={(e) => setExp({ ...exp, split: Number(e.target.value) })} onMouseUp={() => api(`/pages/${page.id}/experiment`, 'PUT', { split: exp.split })} /></Field>
        <div className="row"><button type="button" className="btn ghost" onClick={async () => { await api(`/pages/${page.id}/experiment?winner=a`, 'DELETE'); await reload(); setExp(null); }}>أبقِ A</button><button type="button" className="btn ghost" onClick={async () => { await api(`/pages/${page.id}/experiment?winner=b`, 'DELETE'); await reload(); setExp(null); }}>انشر B</button></div>
      </div>}
    {page.status === 'published' && canPublish && <button type="button" className="btn danger full mt" onClick={async () => { if (confirm('إيقاف نشر الصفحة؟ سيظهر للزوار أنها غير متاحة.')) { await api(`/pages/${page.id}/unpublish`, 'POST'); await reload(); } }}>إيقاف النشر</button>}
  </>;
}

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return <div className="modal-bg" onClick={onClose}><div className="modal" role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}><header><h3>{title}</h3><button type="button" className="icon-btn" aria-label="إغلاق" onClick={onClose}>×</button></header>{children}</div></div>;
}

function PublishModal({ page, onClose, onPublish, reload, flash, persist }: { page: Detail; onClose: () => void; onPublish: () => void; reload: () => Promise<void>; flash: (m: string) => void; persist: () => Promise<void> }) {
  const [at, setAt] = useState('');
  const [err, setErr] = useState('');
  const schedule = async (t: number | null) => {
    setErr('');
    try { await persist(); await api(`/pages/${page.id}/schedule`, 'POST', { at: t }); await reload(); flash(t ? 'تمت الجدولة' : 'أُلغيت الجدولة'); onClose(); } catch (e) { setErr((e as Error).message); }
  };
  return <Modal title="نشر الصفحة" onClose={onClose}>
    <p>التعديلات تظهر للزوار فورًا، والنسخة الحالية تبقى في السجل.</p>
    <button type="button" className="btn primary full" onClick={onPublish}>انشر الآن</button>
    <h4><Clock size={14} /> أو جدول النشر</h4>
    {page.publishAt && <p className="note">مجدولة: {when(page.publishAt)} <button type="button" className="link-btn" onClick={() => schedule(null)}>إلغاء</button></p>}
    <div className="row"><input type="datetime-local" dir="ltr" value={at} onChange={(e) => setAt(e.target.value)} /><button type="button" className="btn ghost" disabled={!at} onClick={() => schedule(new Date(at).getTime())}>جدولة</button></div>
    {err && <p className="err-text">{err}</p>}
  </Modal>;
}

function HistoryModal({ id, onClose, onRestore }: { id: string; onClose: () => void; onRestore: () => void }) {
  const [v, setV] = useState<any[] | null>(null);
  useEffect(() => { api(`/pages/${id}/versions`).then((r) => setV(r.versions)); }, [id]);
  return <Modal title="سجل النسخ المنشورة" onClose={onClose}>
    {v === null ? <div className="spinner" /> : v.length === 0 ? <p>لا توجد نسخ منشورة بعد.</p> : <ul className="hist">{v.map((x) => <li key={x.id}><div><b>نسخة {x.n}</b><small>{when(x.created_at)} · {x.by_email}</small></div><button type="button" className="btn ghost small" onClick={async () => { await api(`/pages/${id}/versions/${x.id}/restore`, 'POST'); onRestore(); }}>استرجاع</button></li>)}</ul>}
  </Modal>;
}


/** A warning under «صورة المشاركة» when the share picture is another product's than the page's own (server: og-check). */
function OgCheck({ pageId, image, productId }: { pageId: string; image: string; productId: string | null }) {
  const [warning, setWarning] = useState<string | null>(null);
  useEffect(() => {
    if (!productId) { setWarning(null); return; }
    const t = setTimeout(() => { api<{ warning: string | null }>(`/pages/${pageId}/og-check${image ? `?image=${encodeURIComponent(image)}` : ''}`).then((r) => setWarning(r.warning)).catch(() => setWarning(null)); }, 600);
    return () => clearTimeout(t);
  }, [pageId, image, productId]);
  return warning ? <p className="banner warn" role="alert">{warning}</p> : null;
}
