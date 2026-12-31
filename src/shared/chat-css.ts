// The chat window's styles, shipped inside the landing script so any page that opens the chat has them.
// A messaging-app look customers already know: green bar, warm patterned wall, tailed bubbles, ticks.
export const CHAT_CSS = `.zc{position:fixed;inset:0;z-index:70;background:#0b141a8c;display:grid;place-items:center;padding:16px;animation:zcf .2s ease;font-family:-apple-system,"Segoe UI",Roboto,"Helvetica Neue","Noto Sans Arabic",Tahoma,Arial,sans-serif}
.zc[hidden],.zc-open[hidden],.zc-q[hidden],.zc-f[hidden]{display:none}
.zc-dock{position:fixed;inset-block-end:calc(84px + env(safe-area-inset-bottom,0px));inset-inline:16px;z-index:65;display:flex;flex-wrap:wrap;gap:6px;pointer-events:none}
.zc-dock>.zc-open{position:static;pointer-events:auto;white-space:nowrap}
.zc-dock:has(.zc-now)>.zc-open{padding:10px 13px;gap:6px;font-size:14px}
.zc-open.zc-now{background:#1d5fbf}
.zc-open.zc-now svg{width:18px;height:18px}
.zc-p{width:100%;max-width:420px;height:min(720px,92vh);background:#efeae2;color:#111b21;border-radius:14px;display:flex;flex-direction:column;overflow:hidden;box-shadow:0 30px 80px -20px #0009;animation:zcu .28s cubic-bezier(.2,.8,.2,1)}
.zc-h{display:flex;align-items:center;gap:8px;padding:8px 10px;min-height:58px;background:#008069;color:#fff;flex:none}
.zc-x{flex:none;width:36px;height:36px;border:0;border-radius:50%;background:transparent;color:inherit;display:grid;place-items:center;cursor:pointer}
.zc-x:hover{background:#ffffff1f}.zc-x:focus{outline:none}.zc-x:focus-visible{box-shadow:0 0 0 2px #ffffffb3}
.zc-a{position:relative;flex:none;width:40px;height:40px;border-radius:50%;background:#dfe5e7;color:#54656f;display:grid;place-items:center;font-weight:700;font-size:18px}
.zc-a{overflow:hidden}.zc-a img{position:absolute;inset:0;width:100%;height:100%;max-width:none;border-radius:50%;object-fit:cover;display:block}
.zc-a i{position:absolute;inset-block-end:0;inset-inline-end:0;width:11px;height:11px;border-radius:50%;background:#25d366;border:2px solid #008069}
.zc-w{flex:1;min-width:0;display:grid;line-height:1.25}.zc-w b{font-size:16.5px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.zc-w small{font-size:13px;opacity:.85;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.zc-m{flex:1;overflow-y:auto;overflow-x:hidden;padding:10px 4% 12px;display:flex;flex-direction:column;gap:3px;overscroll-behavior:contain;background-color:#efeae2;background-image:radial-gradient(#d6cdbd 1.1px,transparent 1.3px),radial-gradient(#e2dace 1px,transparent 1.2px);background-size:22px 22px,22px 22px;background-position:0 0,11px 11px}
.zc-day{align-self:center;margin:6px 0 8px;background:#fffffff2;color:#54656f;font-size:12.5px;padding:5px 12px;border-radius:7.5px;box-shadow:0 1px .5px #0b141a21}
.zc-sys{align-self:center;max-width:88%;margin:0 0 10px;background:#ffeecd;color:#54656f;font-size:12.5px;line-height:1.5;padding:6px 12px;border-radius:7.5px;text-align:center;box-shadow:0 1px .5px #0b141a21}
.zc-b{position:relative;max-width:82%;padding:6px 8px 8px 9px;border-radius:7.5px;font-size:14.6px;line-height:1.45;overflow-wrap:anywhere;box-shadow:0 1px .5px #0b141a21;animation:zcm .18s ease both;margin-top:5px}
.zc-b p{margin:0;white-space:pre-wrap;display:inline}
.zc-meta{float:inline-end;display:inline-flex;align-items:center;gap:3px;margin:6px 0 -4px;margin-inline-start:10px;font-size:11px;color:#667781;direction:ltr;line-height:1}
.zc-tick{width:16px;height:11px;color:#53bdeb}
.zc-b.u{align-self:flex-start;background:#d9fdd3;border-start-start-radius:0}
.zc-b.a{align-self:flex-end;background:#fff;border-start-end-radius:0}
.zc-b.u::before,.zc-b.a::before{content:"";position:absolute;top:0;width:8px;height:13px}
.zc-b.u::before{inset-inline-start:-8px;background:linear-gradient(to bottom right,#d9fdd3 50%,transparent 50%)}
.zc-b.a::before{inset-inline-end:-8px;background:linear-gradient(to bottom left,#fff 50%,transparent 50%)}
.zc-b+.zc-b.u,.zc-b+.zc-b.a{margin-top:2px}
.zc-b.a.zc-s{background:#e7f0fd}.zc-b.a.zc-s::before{background:linear-gradient(to bottom left,#e7f0fd 50%,transparent 50%)}
.zc-by{display:block;font-size:12.5px;font-weight:700;color:#1d5fbf;margin-bottom:1px}
.zc-b.zc-g{padding:3px 3px 6px;max-width:78%}
.zc-gi{display:grid;gap:3px;grid-template-columns:1fr 1fr;width:min(260px,66vw)}
.zc-gi.n1{grid-template-columns:1fr}
.zc-gb{display:block;padding:0;border:0;background:#e9edef;border-radius:6px;overflow:hidden;cursor:zoom-in;aspect-ratio:1}
.zc-gi.n1 .zc-gb{aspect-ratio:auto;max-height:320px}.zc-gi.n3 .zc-gb:first-child{grid-column:span 2;aspect-ratio:2/1}
.zc-gb img{width:100%;height:100%;max-width:none;object-fit:cover;display:block}
.zc-gb:focus-visible{outline:2px solid #00a884;outline-offset:1px}
.zc-g p{display:block;padding:5px 6px 0;font-size:13.5px;color:#3b4a54}
.zc-g .zc-meta{margin-inline-end:4px}
.zc-lb{position:fixed;inset:0;z-index:80;background:#000000eb;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;padding:56px 12px 20px;cursor:zoom-out}
.zc-lb[hidden]{display:none}
.zc-lb img{max-width:100%;max-height:80vh;object-fit:contain;border-radius:6px}
.zc-lb p{margin:0;color:#fff;text-align:center;font-size:14.5px;line-height:1.5;max-width:520px}
.zc-lb button{position:absolute;top:10px;inset-inline-end:10px;width:40px;height:40px;border:0;border-radius:50%;background:#ffffff26;color:#fff;font-size:22px;line-height:1;cursor:pointer}
.zc-open.zc-new{background:#1d5fbf;animation:zcm .25s ease both}
.zc-t{display:flex;gap:4px;padding:12px 14px}.zc-t span{width:7px;height:7px;border-radius:50%;background:#8696a0;animation:zcd 1s infinite}.zc-t span:nth-child(2){animation-delay:.15s}.zc-t span:nth-child(3){animation-delay:.3s}
.zc-n{align-self:center;max-width:88%;margin:6px 0;background:#fffffff2;color:#54656f;font-size:12.5px;padding:5px 12px;border-radius:7.5px;text-align:center;box-shadow:0 1px .5px #0b141a21}
.zc-ok{align-self:flex-end;max-width:86%;margin-top:6px;background:#fff;border-radius:7.5px;padding:10px 12px;display:grid;gap:6px;box-shadow:0 1px .5px #0b141a21;animation:zcm .25s ease both}
.zc-ok h4{margin:0;font-size:16px}.zc-ok p{margin:0;font-size:14px;color:#3b4a54}
.zc-badge{justify-self:start;background:#d9fdd3;color:#0a7a3e;font-weight:700;font-size:13px;border-radius:999px;padding:3px 10px}
.zc-ok dl{display:grid;grid-template-columns:auto 1fr;gap:4px 12px;margin:4px 0 0;font-size:13.5px;border-top:1px solid #e9edef;padding-top:8px}.zc-ok dt{color:#667781}.zc-ok dd{margin:0;font-weight:600;overflow-wrap:anywhere}
.zc-foot{flex:none;background:#f0f2f5;padding:6px 8px 8px}
.zc-q{display:flex;gap:6px;padding:2px 2px 8px;overflow-x:auto;scrollbar-width:none}
.zc-q button{flex:none;border:0;color:#008069;background:#fff;border-radius:18px;padding:7px 14px;font:inherit;font-size:14px;font-weight:600;cursor:pointer;white-space:nowrap;box-shadow:0 1px .5px #0b141a21}
.zc-q button:disabled{opacity:.5}
.zc-f{display:flex;align-items:flex-end;gap:6px}
.zc-f textarea{flex:1;min-width:0;resize:none;border:0;border-radius:22px;padding:11px 16px;font:inherit;font-size:16px;line-height:1.35;max-height:120px;background:#fff;color:#111b21;outline:none;box-shadow:0 1px .5px #0b141a14}
.zc-f textarea::placeholder{color:#8696a0}
.zc-f button{flex:none;width:46px;height:46px;border:0;border-radius:50%;background:#00a884;color:#fff;display:grid;place-items:center;cursor:pointer;box-shadow:0 1px 2px #0b141a33}
.zc-f button:disabled{opacity:.55;cursor:default}
.zc-f button svg{transform:scaleX(-1)}
.zc-open{position:fixed;inset-block-end:16px;inset-inline-start:16px;z-index:65;display:flex;align-items:center;gap:8px;border:0;border-radius:999px;padding:11px 16px;background:#00a884;color:#fff;font-weight:700;box-shadow:0 12px 30px -10px #0006;cursor:pointer;font-family:-apple-system,"Segoe UI",Roboto,"Noto Sans Arabic",Tahoma,sans-serif}
body:has(#lp-sticky:not([data-away])) .zc-open{inset-block-end:calc(84px + env(safe-area-inset-bottom,0px))}
.zc-p{position:relative}
.zc-cb{flex:none;width:40px;height:40px;border:0;border-radius:50%;background:transparent;color:inherit;display:grid;place-items:center;cursor:pointer}
.zc-cb[hidden]{display:none}.zc-cb:hover{background:#ffffff1f}.zc-cb:focus{outline:none}.zc-cb:focus-visible{box-shadow:0 0 0 2px #ffffffb3}.zc-cb:disabled{opacity:.5;cursor:default}
.zc-call{position:absolute;inset:0;z-index:5;display:flex;flex-direction:column;align-items:center;justify-content:space-between;gap:14px;padding:44px 20px 34px;background:linear-gradient(180deg,#0b3d36,#071d1a);color:#fff;text-align:center;animation:zcf .2s ease}
.zc-call[hidden]{display:none}
.zc-call .zc-ca{position:relative;width:112px;height:112px;border-radius:50%;background:#dfe5e7;color:#54656f;display:grid;place-items:center;font-size:44px;font-weight:700;overflow:hidden;box-shadow:0 0 0 0 #25d36680}
.zc-call .zc-ca img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
.zc-call.on .zc-ca{animation:zcr 1.8s ease-out infinite}
.zc-call.talk .zc-ca{animation:zcr .9s ease-out infinite}
.zc-call h4{margin:12px 0 2px;font-size:22px;font-weight:600}
.zc-cs{font-size:14.5px;opacity:.85;direction:rtl}
.zc-ct{font-size:13px;opacity:.7;direction:ltr;font-variant-numeric:tabular-nums}
.zc-cc{min-height:3.2em;max-width:100%;font-size:15px;line-height:1.55;opacity:.92;overflow:hidden;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical}
.zc-cn{display:flex;gap:28px;align-items:center}
.zc-cn button{width:64px;height:64px;border:0;border-radius:50%;display:grid;place-items:center;cursor:pointer;color:#fff;background:#ffffff26}
.zc-cn button[aria-pressed="true"]{background:#fff;color:#0b3d36}
.zc-cn .zc-hang{background:#e5484d;width:72px;height:72px}
.zc-cn button:focus{outline:none}.zc-cn button:focus-visible{box-shadow:0 0 0 3px #ffffffb3}
.zc-cn small{display:block;font-size:12px;opacity:.8;margin-top:6px}
@keyframes zcr{0%{box-shadow:0 0 0 0 #25d36680}100%{box-shadow:0 0 0 22px #25d36600}}
@keyframes zcf{from{opacity:0}}@keyframes zcu{from{transform:translateY(24px);opacity:0}}@keyframes zcm{from{transform:translateY(4px);opacity:0}}@keyframes zcd{0%,60%,100%{opacity:.3}30%{opacity:1}}
@media (max-width:639px){.zc{padding:0;place-items:stretch;background:#0b141a}.zc-p{position:fixed;inset-inline:0;top:0;max-width:none;height:100dvh;border-radius:0}}
@media (prefers-reduced-motion:reduce){.zc,.zc-p,.zc-b,.zc-ok,.zc-lb,.zc-call,.zc-call .zc-ca{animation:none}.zc-t span{animation:none}}`;
