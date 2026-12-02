import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, Earth, Plus, Store } from 'lucide-react';
import { api, navigate } from './api.ts';

export interface CountryRef { code: string; name: string }
export interface StoreRef { id: string; name: string; main: boolean }

/** A menu that closes on a click outside it or on Escape. */
function useMenu() {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    addEventListener('mousedown', close); addEventListener('keydown', esc);
    return () => { removeEventListener('mousedown', close); removeEventListener('keydown', esc); };
  }, [open]);
  return { open, setOpen, box };
}

/**
 * The country switcher at the top, like the OMS's: the dashboard works in one country at a time — its pages, products,
 * orders, carts, chats and numbers. The choice is kept on the account, so the next visit opens on it.
 */
export function CountrySwitcher({ country, countries, owner, onChange }: { country: string; countries: CountryRef[]; owner: boolean; onChange: (me: any) => void }) {
  const { open, setOpen, box } = useMenu();
  const [busy, setBusy] = useState(false);
  const current = countries.find((c) => c.code === country);
  const pick = async (code: string) => {
    setOpen(false);
    if (code === country) return;
    setBusy(true);
    try { onChange(await api('/me/country', 'PUT', { country: code })); } catch (e) { alert((e as Error).message); } finally { setBusy(false); }
  };
  return <div className="tb-user tb-country" ref={box}>
    <button type="button" className="tb-cc" aria-haspopup="menu" aria-expanded={open} aria-label={`البلد: ${current?.name ?? country}. بدّل البلد`} title="بدّل البلد" disabled={busy} onClick={() => { if (!open) api('/me').then((me) => { if (me.countries?.length !== countries.length) onChange(me); }).catch(() => {}); setOpen((o) => !o); }}>
      <Earth size={17} /><span>{current?.name ?? country}</span><ChevronDown size={14} />
    </button>
    {open && <div className="tb-menu tb-cc-menu" role="menu">
      <small className="muted">كل شي بالشاشات (الصفحات، المنتجات، الطلبات، السلات، المحادثات، التحليلات) لهالبلد</small>
      {countries.map((c) => <button key={c.code} type="button" role="menuitemradio" aria-checked={c.code === country} className={c.code === country ? 'on' : ''} onClick={() => pick(c.code)}>
        <span className="cc-code" dir="ltr">{c.code}</span>{c.name}{c.code === country && <Check size={14} />}
      </button>)}
      {owner && <button type="button" className="cc-add" onClick={() => { setOpen(false); navigate('/settings'); }}><Plus size={14} /> أضف بلد</button>}
    </div>}
  </div>;
}

/**
 * The store switcher beside the country, like the OMS's stores: a country may have several independent stores, each with
 * its own token, pages, pixels and custom conversions, assistant, orders, carts and numbers. Always shown, as in the OMS:
 * pick the country, then the store (the owner adds them in «الإعدادات ← الربط بنظام الطلبات»); the choice is kept on the account.
 */
export function StoreSwitcher({ store, stores, owner, onChange }: { store: string; stores: StoreRef[]; owner: boolean; onChange: (me: any) => void }) {
  const { open, setOpen, box } = useMenu();
  const [busy, setBusy] = useState(false);
  const current = stores.find((s) => s.id === store);
  const pick = async (id: string) => {
    setOpen(false);
    if (id === store) return;
    setBusy(true);
    try { onChange(await api('/me/store', 'PUT', { store: id })); } catch (e) { alert((e as Error).message); } finally { setBusy(false); }
  };
  if (!stores.length) return null;
  return <div className="tb-user tb-country" ref={box}>
    <button type="button" className="tb-cc" aria-haspopup="menu" aria-expanded={open} aria-label={`المتجر: ${current?.name ?? ''}. بدّل المتجر`} title="بدّل المتجر" disabled={busy} onClick={() => setOpen((o) => !o)}>
      <Store size={17} /><span>{current?.name ?? 'المتجر'}</span><ChevronDown size={14} />
    </button>
    {open && <div className="tb-menu tb-cc-menu" role="menu">
      <small className="muted">كل متجر مستقل: توكنه، صفحاته، البكسل والتحويلات المخصّصة، المساعد، الطلبات والأرقام</small>
      {stores.map((s) => <button key={s.id} type="button" role="menuitemradio" aria-checked={s.id === store} className={s.id === store ? 'on' : ''} onClick={() => pick(s.id)}>
        {s.name}{s.id === store && <Check size={14} />}
      </button>)}
      {owner && <button type="button" className="cc-add" onClick={() => { setOpen(false); navigate('/settings'); }}><Plus size={14} /> أضف متجر</button>}
    </div>}
  </div>;
}
