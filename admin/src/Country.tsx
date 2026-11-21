import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, Earth, Plus } from 'lucide-react';
import { api, navigate } from './api.ts';

export interface CountryRef { code: string; name: string }

/**
 * The country switcher at the top, like the OMS's: the dashboard works in one country at a time — its pages, products,
 * orders, carts, chats and numbers. The choice is kept on the account, so the next visit opens on it.
 */
export function CountrySwitcher({ country, countries, owner, onChange }: { country: string; countries: CountryRef[]; owner: boolean; onChange: (me: any) => void }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    addEventListener('mousedown', close); addEventListener('keydown', esc);
    return () => { removeEventListener('mousedown', close); removeEventListener('keydown', esc); };
  }, [open]);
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
