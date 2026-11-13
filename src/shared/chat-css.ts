// The chat window's styles, shipped inside the landing script so any page that opens the chat has them.
export const CHAT_CSS = `.zc{position:fixed;inset:0;z-index:70;background:#0f172a73;display:grid;place-items:center;padding:16px;animation:zcf .2s ease}
.zc[hidden],.zc-open[hidden],.zc-q[hidden],.zc-f[hidden]{display:none}
.zc-p{width:100%;max-width:440px;height:min(680px,90vh);background:var(--surface);color:var(--text);border-radius:20px;display:flex;flex-direction:column;overflow:hidden;box-shadow:0 30px 80px -20px #0007;animation:zcu .28s cubic-bezier(.2,.8,.2,1)}
.zc-h{display:flex;align-items:center;gap:12px;padding:14px 16px;background:var(--accent);color:var(--accent-text,#fff)}
.zc-a{position:relative;flex:none;width:42px;height:42px;border-radius:50%;background:#ffffff2e;display:grid;place-items:center;font-weight:800;font-size:19px}
.zc-a i{position:absolute;inset-block-end:1px;inset-inline-end:1px;width:11px;height:11px;border-radius:50%;background:#22c55e;border:2px solid var(--accent)}
.zc-w{flex:1;min-width:0;display:grid;line-height:1.3}.zc-w b{font-size:16px}.zc-w small{opacity:.85;font-size:12.5px}
.zc-x{flex:none;width:38px;height:38px;border:0;border-radius:50%;background:#ffffff26;color:inherit;font-size:24px;line-height:1;cursor:pointer}
.zc-ai{margin:0;padding:6px 14px;font-size:12px;color:var(--muted);background:var(--tint);text-align:center}
.zc-m{flex:1;overflow-y:auto;overflow-x:hidden;padding:14px 12px;display:flex;flex-direction:column;gap:8px;background:var(--bg);overscroll-behavior:contain}
.zc-b{max-width:84%;padding:9px 13px 5px;border-radius:16px;font-size:15px;line-height:1.6;overflow-wrap:anywhere;animation:zcm .22s ease both}
.zc-b p{margin:0;white-space:pre-wrap}.zc-b time{display:block;font-size:10.5px;opacity:.6;margin-top:2px;text-align:end;direction:ltr}
.zc-b.u{align-self:flex-start;background:var(--accent);color:var(--accent-text,#fff);border-end-start-radius:5px}
.zc-b.a{align-self:flex-end;background:var(--surface);border:1px solid var(--line);border-end-end-radius:5px}
.zc-t{display:flex;gap:4px;padding:13px 15px}.zc-t span{width:7px;height:7px;border-radius:50%;background:var(--muted);animation:zcd 1s infinite}.zc-t span:nth-child(2){animation-delay:.15s}.zc-t span:nth-child(3){animation-delay:.3s}
.zc-n{align-self:center;max-width:90%;font-size:12.5px;color:var(--muted);background:var(--tint);padding:5px 12px;border-radius:999px;text-align:center}
.zc-q{display:flex;gap:6px;padding:8px 10px 0;overflow-x:auto;scrollbar-width:none;background:var(--surface)}
.zc-q button{flex:none;border:1px solid var(--accent);color:var(--accent);background:var(--surface);border-radius:999px;padding:6px 13px;font-size:13.5px;font-weight:700;cursor:pointer;white-space:nowrap}
.zc-q button:disabled{opacity:.5}
.zc-f{display:flex;align-items:flex-end;gap:8px;padding:10px;border-top:1px solid var(--line);background:var(--surface)}
.zc-f textarea{flex:1;min-width:0;resize:none;border:1px solid var(--line);border-radius:22px;padding:10px 14px;font-size:16px;line-height:1.45;max-height:120px;background:var(--bg);outline:none}
.zc-f textarea:focus{border-color:var(--accent)}
.zc-f button{flex:none;width:44px;height:44px;border:0;border-radius:50%;background:var(--accent);color:var(--accent-text,#fff);display:grid;place-items:center;cursor:pointer}
.zc-f button:disabled{opacity:.45;cursor:default}
.zc-ok{align-self:stretch;border:1px solid #16a34a55;background:#16a34a12;border-radius:16px;padding:14px;display:grid;gap:6px;text-align:center;animation:zcm .3s ease both}
.zc-ok h4{margin:0;font-size:17px}.zc-ok p{margin:0;font-size:14px;color:var(--muted)}
.zc-badge{justify-self:center;background:#16a34a;color:#fff;font-weight:800;font-size:13px;border-radius:999px;padding:4px 12px}
.zc-ok dl{display:grid;grid-template-columns:auto 1fr;gap:4px 12px;margin:6px 0 0;text-align:start;font-size:14px}.zc-ok dt{color:var(--muted)}.zc-ok dd{margin:0;font-weight:700;overflow-wrap:anywhere}
.zc-open{position:fixed;inset-block-end:16px;inset-inline-start:16px;z-index:65;display:flex;align-items:center;gap:8px;border:0;border-radius:999px;padding:11px 16px;background:var(--accent);color:var(--accent-text,#fff);font-weight:800;box-shadow:0 12px 30px -10px #0006;cursor:pointer}
.zc-a img{width:100%;height:100%;border-radius:50%;object-fit:cover;display:block}
@keyframes zcf{from{opacity:0}}@keyframes zcu{from{transform:translateY(24px);opacity:0}}@keyframes zcm{from{transform:translateY(6px);opacity:0}}@keyframes zcd{0%,60%,100%{opacity:.3}30%{opacity:1}}
@media (max-width:639px){.zc{padding:0;place-items:stretch}.zc-p{position:fixed;inset-inline:0;top:0;max-width:none;height:100dvh;border-radius:0}}
@media (prefers-reduced-motion:reduce){.zc,.zc-p,.zc-b,.zc-ok{animation:none}.zc-t span{animation:none}}`;
