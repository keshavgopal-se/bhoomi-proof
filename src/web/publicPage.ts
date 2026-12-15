import { t, type Lang } from '../i18n/index.js';
import type { PublicView } from '../services/publicService.js';

/**
 * Server-rendered public verification page (blueprint 9.2 / Milestone 3).
 *
 * Both languages are in the HTML and CSS shows one, so the ಕನ್ನಡ | EN toggle is instant and works
 * without a round trip; the choice is kept in localStorage and a cookie so the next visit renders in
 * it. No framework and no third-party requests: one HTML response, a ~2 KB script, and the Kannada
 * font only when Kannada text is on screen (unicode-range).
 */

export function esc(v: unknown): string {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

/** One translatable string, rendered in both languages; CSS shows the active one. */
function tr(en: string, kn: string, tag = 'span'): string {
  return `<${tag} lang="en" class="l-en">${esc(en)}</${tag}><${tag} lang="kn" class="l-kn">${esc(kn)}</${tag}>`;
}
const k = (key: string, vars: Record<string, string> = {}) => tr(t('en', key, vars), t('kn', key, vars));

const CSS = `
@font-face{font-family:"BP Kannada";src:url(/static/fonts/kn-400.ttf) format("truetype");font-weight:400;font-display:swap;unicode-range:U+0C80-0CFF,U+200C-200D}
@font-face{font-family:"BP Kannada";src:url(/static/fonts/kn-700.ttf) format("truetype");font-weight:700;font-display:swap;unicode-range:U+0C80-0CFF,U+200C-200D}
:root{--brand:#0f5136;--ok:#157a42;--warn:#8a5200;--alert:#b3261e;--info:#2f5d7c;--ink:#14211b;--mut:#4b5d54;--bg:#f4f2ed;--card:#fff;--line:#e4dfd4}
*{box-sizing:border-box}
html[data-lang=en] .l-kn,html[data-lang=kn] .l-en{display:none}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,"BP Kannada","Noto Sans Kannada",sans-serif;-webkit-text-size-adjust:100%}
header{background:var(--brand);color:#fff;padding:12px 16px;display:flex;justify-content:space-between;align-items:center;gap:12px}
header b{font-size:20px;font-weight:800;letter-spacing:-.01em}
.tg{display:flex;border:1px solid rgba(255,255,255,.55);border-radius:99px;overflow:hidden}
.tg a{color:#fff;text-decoration:none;font-weight:700;font-size:14px;min-height:40px;min-width:56px;display:flex;align-items:center;justify-content:center;padding:0 12px}
.tg a[aria-pressed=true]{background:#fff;color:var(--brand)}
main{max-width:560px;margin:0 auto;padding:16px;display:flex;flex-direction:column;gap:14px}
.banner{border-radius:12px;padding:12px 14px;display:flex;gap:10px;align-items:flex-start}
.banner svg{flex:none;margin-top:2px}
.banner strong{display:block;font-size:17px;line-height:1.3}
.banner p{margin:2px 0 0;font-size:14px}
.b-ACTIVE{background:#1f8a4c;color:#fff}
.b-DISPUTE_HOLD{background:#fff4e0;border:2px solid #d97706;color:#5c3300}
.b-EXPIRED,.b-REVOKED{background:#4a4f4c;color:#fff}
h1{margin:0;font-size:30px;line-height:1.15}
.loc{margin:2px 0 0;color:var(--mut);font-size:15px}
.card{background:var(--card);border-radius:12px;padding:12px 14px}
.card h2{margin:0 0 6px;font-size:13px;color:var(--mut);font-weight:700}
.pill{display:inline-block;background:#dfeee5;color:var(--brand);font-weight:700;font-size:13px;padding:3px 10px;border-radius:99px;margin-bottom:6px}
.checks{list-style:none;margin:0;padding:0}
.checks li{display:flex;gap:10px;padding:8px 0;border-top:1px solid var(--line);font-size:15px}
.checks li:first-child{border-top:0}
.checks i{flex:none;width:22px;height:22px;border-radius:50%;display:flex;align-items:center;justify-content:center;color:#fff;font-style:normal;font-weight:800;font-size:13px}
.t-ok i{background:var(--ok)}.t-warn i{background:#b86e00}.t-alert i{background:var(--alert)}.t-info i{background:var(--info)}
.sil{display:flex;gap:12px;align-items:center}
.sil svg{flex:none;width:84px;height:84px;filter:blur(1.2px)}
.sil p{margin:0;font-size:13px;color:var(--mut)}
.meta{font-size:14px;color:var(--mut);margin:0}
.meta b{color:var(--ink)}
.btn{display:flex;align-items:center;justify-content:center;gap:8px;min-height:48px;border-radius:10px;font:inherit;font-weight:700;font-size:15px;text-decoration:none;cursor:pointer;padding:8px 14px;text-align:center}
.btn-p{background:var(--brand);color:#fff;border:0}
.btn-s{background:#fff;color:var(--brand);border:1.5px solid var(--brand)}
.btn-w{background:transparent;color:#8a3a00;border:0;text-decoration:underline;min-height:44px}
.row{display:flex;gap:8px;flex-wrap:wrap}.row .btn{flex:1 1 160px}
.note{font-size:13px;color:var(--mut);margin:0}
.fine{font-size:12px;line-height:1.5;color:#55655c;margin:0}
.toast{background:#e8f4ec;border:1px solid #9cc9ad;color:#0c4027;border-radius:10px;padding:10px 12px;font-size:14px}
.toast[hidden]{display:none}
dialog{border:0;border-radius:16px;padding:0;width:min(520px,calc(100% - 24px));max-height:calc(100% - 24px)}
dialog::backdrop{background:rgba(10,20,15,.55)}
form{padding:18px 16px;display:flex;flex-direction:column;gap:12px}
form h2{margin:0;font-size:20px}
fieldset{border:0;margin:0;padding:0;display:flex;flex-direction:column;gap:4px}
legend{font-size:14px;color:var(--mut);margin-bottom:4px}
label.opt{display:flex;gap:10px;align-items:flex-start;min-height:44px;padding:6px 0;font-size:15px}
label.opt input{width:20px;height:20px;margin-top:2px;flex:none}
.fld{display:flex;flex-direction:column;gap:4px;font-size:14px;color:var(--mut)}
.fld input,.fld textarea{font:inherit;font-size:16px;color:var(--ink);border:1px solid #c9c3b6;border-radius:10px;padding:10px;min-height:44px}
.fld textarea{min-height:80px;resize:vertical}
.err{color:var(--alert);font-size:14px;margin:0}
.err:empty{display:none}
:focus-visible{outline:3px solid #1f6fd1;outline-offset:2px}
@media (prefers-reduced-motion:reduce){*{scroll-behavior:auto!important}}
`;

const ICON_OK = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" aria-hidden="true"><path d="M5 12l5 5L20 7"/></svg>';
const ICON_WARN = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#b45309" stroke-width="2.2" aria-hidden="true"><path d="M12 3l10 18H2z"/><path d="M12 10v5M12 18v.5"/></svg>';
const ICON_OFF = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M6 6l12 12"/></svg>';
const TONE_MARK: Record<string, string> = { ok: '✓', warn: '!', alert: '!', info: 'i' };

function banner(v: PublicView): string {
  if (v.status === 'ACTIVE') {
    return `<div class="banner b-ACTIVE" data-testid="status-banner" data-status="ACTIVE" role="status">${ICON_OK}<div><strong>${k('status.ACTIVE')}</strong>${
      v.valid_until_ist ? `<p>${k('status.active_until', { date: v.valid_until_ist })}</p>` : ''
    }</div></div>`;
  }
  if (v.status === 'DISPUTE_HOLD') {
    return `<div class="banner b-DISPUTE_HOLD" data-testid="status-banner" data-status="DISPUTE_HOLD" role="alert">${ICON_WARN}<div><strong>${k('status.DISPUTE_HOLD')}</strong><p>${k('status.dispute_body')}</p></div></div>`;
  }
  return `<div class="banner b-${v.status}" data-testid="status-banner" data-status="${v.status}" role="alert">${ICON_OFF}<div><strong>${k(`status.${v.status}`)}</strong><p>${k('status.inactive_body')}</p></div></div>`;
}

/** What ವಿವರ ಕೇಳಿ reads aloud, per language: status, place, capture mode, checks, timestamp. */
function speechText(v: PublicView, lang: Lang): string {
  const parts: string[] = [];
  parts.push(v.status === 'ACTIVE' ? t(lang, 'status.ACTIVE').replace(' · ', '. ') : t(lang, `status.${v.status}`));
  if (v.status === 'DISPUTE_HOLD') parts.push(t(lang, 'status.dispute_body'));
  if (v.status === 'EXPIRED' || v.status === 'REVOKED') parts.push(t(lang, 'status.inactive_body'));
  const l = v.location;
  parts.push(`${l.village[lang]}, ${l.taluk[lang]}, ${l.district[lang]}`);
  parts.push(v.boundary_disclosure[lang]);
  for (const c of v.checks) parts.push(c[lang]);
  parts.push(v.disclaimer[lang]);
  return parts.join('. ').replace(/\.\./g, '.');
}

function silhouette(v: PublicView): string {
  if (!v.silhouette) return '';
  const pts = v.silhouette.map(([x, y]) => `${x},${y}`).join(' ');
  return `<div class="card sil" data-testid="silhouette"><svg viewBox="-6 -6 112 112" role="img" aria-label="Boundary outline"><polygon points="${esc(pts)}" fill="#cfe5d7" stroke="#0f5136" stroke-width="4" stroke-linejoin="round"/></svg><p>${k('page.silhouette')}</p></div>`;
}

export function renderPublicPage(v: PublicView, opts: { nonce: string; lang: Lang }): string {
  const l = v.location;
  const active = v.status === 'ACTIVE';
  const canDispute = v.status === 'ACTIVE' || v.status === 'DISPUTE_HOLD';
  const data = {
    code: v.short_code,
    dispute_url: v.dispute_url,
    speech: { en: speechText(v, 'en'), kn: speechText(v, 'kn') },
    msg: {
      en: { stop: t('en', 'page.listen_stop'), fallback: t('en', 'page.listen_fallback'), none: t('en', 'page.listen_none'), hold: t('en', 'dispute.thanks_hold'), logged: t('en', 'dispute.thanks_logged'), error: t('en', 'dispute.error'), phone: t('en', 'dispute.invalid_phone'), reason: t('en', 'dispute.reason_required') },
      kn: { stop: t('kn', 'page.listen_stop'), fallback: t('kn', 'page.listen_fallback'), none: t('kn', 'page.listen_none'), hold: t('kn', 'dispute.thanks_hold'), logged: t('kn', 'dispute.thanks_logged'), error: t('kn', 'dispute.error'), phone: t('kn', 'dispute.invalid_phone'), reason: t('kn', 'dispute.reason_required') },
    },
  };
  const reasons = v.dispute_reasons
    .map(
      (r) =>
        `<label class="opt"><input type="radio" name="reason_code" value="${r}" data-testid="reason-${r}"><span>${k(`dispute.reason.${r}`)}</span></label>`,
    )
    .join('');
  const checks = v.checks
    .map((c) => `<li class="t-${c.tone}" data-tone="${c.tone}"><i aria-hidden="true">${TONE_MARK[c.tone]}</i><span>${tr(c.en, c.kn)}</span></li>`)
    .join('');

  return `<!doctype html>
<html lang="${opts.lang}" data-lang="${opts.lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex">
<meta name="referrer" content="no-referrer">
<title>${esc(`${l.village.en} · ${t('en', 'page.title')} · BhoomiProof`)}</title>
<style nonce="${opts.nonce}">${CSS}</style>
</head>
<body>
<header>
  <b>BhoomiProof</b>
  <nav class="tg" aria-label="${esc(t(opts.lang, 'page.lang_label'))}" data-testid="lang-toggle">
    <a href="?lang=kn" lang="kn" data-set-lang="kn" aria-pressed="${opts.lang === 'kn'}" data-testid="lang-kn">ಕನ್ನಡ</a>
    <a href="?lang=en" lang="en" data-set-lang="en" aria-pressed="${opts.lang === 'en'}" data-testid="lang-en">EN</a>
  </nav>
</header>
<main data-testid="page" data-short-code="${esc(v.short_code)}">
  <div class="toast" id="toast" role="status" data-testid="toast" hidden></div>
  ${banner(v)}
  <div>
    ${v.status === 'EXPIRED' || v.status === 'REVOKED' ? `<p class="note">${k('page.last_known')}</p>` : ''}
    <h1 data-testid="village">${tr(l.village.en, l.village.kn)}</h1>
    <p class="loc" data-testid="location">${tr(`${l.hobli.en} ${t('en', 'page.hobli')} · ${l.taluk.en} ${t('en', 'page.taluk')} · ${l.district.en} ${t('en', 'page.district')}`, `${l.hobli.kn} ${t('kn', 'page.hobli')} · ${l.taluk.kn} ${t('kn', 'page.taluk')} · ${l.district.kn} ${t('kn', 'page.district')}`)}</p>
  </div>
  <section class="card" data-testid="capture-mode" data-mode="${v.capture_mode}">
    <h2>${k('page.capture')}</h2>
    <span class="pill">${tr(v.capture_label.en, v.capture_label.kn)}</span>
    <div data-testid="capture-disclosure">${tr(v.boundary_disclosure.en, v.boundary_disclosure.kn)}</div>
  </section>
  ${silhouette(v)}
  ${active ? `<section class="card" data-testid="checks"><h2>${k('page.checks')}</h2><ul class="checks">${checks}</ul></section>` : ''}
  <p class="meta" data-testid="verified-at">${k('adkit.verified_at')}: <b>${esc(v.verified_at_ist)}</b> · ${k('page.snapshot', { n: String(v.snapshot_version) })} · ${k('adkit.proof_id')} <span data-testid="proof-id">${esc(v.proof_id)}</span></p>
  <div class="row">
    <button type="button" class="btn btn-s" id="listen" data-testid="listen" aria-live="polite">▶ <span id="listen-label">${k('page.listen')}</span></button>
    ${active ? `<a class="btn btn-p" href="${esc(v.app_link)}" data-testid="open-app">${k('page.cta_app')}</a>` : ''}
  </div>
  <p class="note" id="listen-note" data-testid="listen-note" hidden></p>
  ${canDispute ? `<button type="button" class="btn btn-w" id="report" data-testid="report">${k('page.report')}</button>` : ''}
  <p class="note">${k('page.privacy_note')}</p>
  <section data-testid="disclaimer">
    <p class="fine" lang="${opts.lang}" data-testid="disclaimer-primary">${esc(v.disclaimer[opts.lang])}</p>
    <p class="fine" lang="${opts.lang === 'en' ? 'kn' : 'en'}" data-testid="disclaimer-secondary">${esc(v.disclaimer[opts.lang === 'en' ? 'kn' : 'en'])}</p>
  </section>
  <p class="fine" data-testid="non-govt">${tr(v.non_govt_notice.en, v.non_govt_notice.kn)}</p>
</main>
${
  canDispute
    ? `<dialog id="dispute" data-testid="dispute-modal" aria-labelledby="dispute-title">
  <form id="dispute-form" novalidate>
    <h2 id="dispute-title">${k('dispute.title')}</h2>
    <fieldset><legend>${k('dispute.reason')}</legend>${reasons}</fieldset>
    <label class="fld">${k('dispute.notes')}<textarea name="notes" maxlength="1000" data-testid="dispute-notes"></textarea></label>
    <label class="fld">${k('dispute.phone')}<input name="reporter_phone" type="tel" inputmode="tel" autocomplete="tel" maxlength="16" data-testid="dispute-phone"><span class="note">${k('dispute.phone_hint')}</span></label>
    <p class="err" id="dispute-err" role="alert" data-testid="dispute-error"></p>
    <div class="row">
      <button type="button" class="btn btn-s" id="dispute-cancel">${k('dispute.cancel')}</button>
      <button type="submit" class="btn btn-p" data-testid="dispute-submit">${k('dispute.submit')}</button>
    </div>
  </form>
</dialog>`
    : ''
}
<script type="application/json" id="bp-data">${JSON.stringify(data).replace(/</g, '\\u003c')}</script>
<script nonce="${opts.nonce}">${CLIENT_JS}</script>
</body>
</html>`;
}

/** Inline client script: language toggle, read-aloud, dispute modal. Plain ES2017, no dependencies. */
const CLIENT_JS = `(function(){
var D=JSON.parse(document.getElementById('bp-data').textContent);
var html=document.documentElement;
function lang(){return html.getAttribute('data-lang')==='kn'?'kn':'en'}
function setLang(l,save){
  html.setAttribute('data-lang',l);html.lang=l;
  var a=document.querySelectorAll('[data-set-lang]');
  for(var i=0;i<a.length;i++)a[i].setAttribute('aria-pressed',String(a[i].getAttribute('data-set-lang')===l));
  if(save){
    try{localStorage.setItem('bp_lang',l)}catch(e){}
    document.cookie='bp_lang='+l+';path=/;max-age=31536000;samesite=lax';
    try{var u=new URL(location.href);u.searchParams.set('lang',l);history.replaceState(null,'',u)}catch(e){}
  }
  stopSpeech();
}
document.addEventListener('click',function(e){
  var t=e.target.closest&&e.target.closest('[data-set-lang]');
  if(t){e.preventDefault();setLang(t.getAttribute('data-set-lang'),true)}
});
try{
  var q=new URL(location.href).searchParams.get('lang');
  var s=localStorage.getItem('bp_lang');
  if(!q&&(s==='kn'||s==='en')&&s!==lang())setLang(s,false);
}catch(e){}
var flash=null;try{flash=sessionStorage.getItem('bp_flash');sessionStorage.removeItem('bp_flash')}catch(e){}
var toast=document.getElementById('toast');
function showToast(m){toast.textContent=m;toast.hidden=false}
if(flash&&D.msg.en[flash])showToast(D.msg[lang()][flash]);

var speaking=false,btn=document.getElementById('listen'),note=document.getElementById('listen-note');
var label=document.getElementById('listen-label'),labelHtml=label.innerHTML;
function stopSpeech(){if(window.speechSynthesis&&speaking){speechSynthesis.cancel()}speaking=false;label.innerHTML=labelHtml;btn.removeAttribute('data-speaking')}
function pickVoice(code){
  var v=(window.speechSynthesis&&speechSynthesis.getVoices())||[];
  for(var i=0;i<v.length;i++)if((v[i].lang||'').toLowerCase().replace('_','-').indexOf(code)===0)return v[i];
  return null;
}
btn.addEventListener('click',function(){
  if(speaking){stopSpeech();return}
  note.hidden=true;
  if(!('speechSynthesis' in window)||typeof SpeechSynthesisUtterance==='undefined'){note.textContent=D.msg[lang()].none;note.hidden=false;return}
  var l=lang(),voice=pickVoice(l==='kn'?'kn':'en-in')||(l==='en'?pickVoice('en'):null),text=D.speech[l],code=l==='kn'?'kn-IN':'en-IN';
  if(l==='kn'&&!voice){voice=pickVoice('en-in')||pickVoice('en');text=D.speech.en;code='en-IN';note.textContent=D.msg.kn.fallback;note.hidden=false}
  var u=new SpeechSynthesisUtterance(text);u.lang=code;if(voice)u.voice=voice;u.rate=0.95;
  u.onend=u.onerror=function(){speaking=false;label.innerHTML=labelHtml;btn.removeAttribute('data-speaking')};
  speechSynthesis.cancel();speechSynthesis.speak(u);speaking=true;btn.setAttribute('data-speaking','true');label.textContent=D.msg[l].stop;
});

var dlg=document.getElementById('dispute');
if(dlg){
  var form=document.getElementById('dispute-form'),err=document.getElementById('dispute-err');
  document.getElementById('report').addEventListener('click',function(){err.textContent='';if(dlg.showModal)dlg.showModal();else dlg.setAttribute('open','')});
  document.getElementById('dispute-cancel').addEventListener('click',function(){dlg.close?dlg.close():dlg.removeAttribute('open')});
  form.addEventListener('submit',function(e){
    e.preventDefault();err.textContent='';
    var m=D.msg[lang()],r=form.querySelector('input[name=reason_code]:checked'),phone=form.reporter_phone.value.trim();
    if(!r){err.textContent=m.reason;return}
    if(phone&&!/^(\\+?91|0)?[ -]?[6-9]\\d{4}[ -]?\\d{5}$/.test(phone)){err.textContent=m.phone;return}
    var sub=form.querySelector('[type=submit]');sub.disabled=true;
    fetch(D.dispute_url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({reason_code:r.value,notes:form.notes.value||undefined,reporter_phone:phone||undefined})})
      .then(function(res){return res.json().then(function(b){return{ok:res.ok,b:b}})})
      .then(function(x){
        if(!x.ok){err.textContent=m.error;sub.disabled=false;return}
        try{sessionStorage.setItem('bp_flash',x.b.placed_hold?'hold':'logged')}catch(e){}
        if(x.b.placed_hold){location.reload()}else{if(dlg.close)dlg.close();showToast(m.logged);sub.disabled=false;form.reset();try{sessionStorage.removeItem('bp_flash')}catch(e){}}
      })
      .catch(function(){err.textContent=m.error;sub.disabled=false});
  });
}
})();`;

export function renderSimplePage(opts: { nonce: string; lang: Lang; titleKey: string; bodyKey: string; links?: { href: string; key: string; primary?: boolean; testid: string }[]; testid: string }): string {
  const links = (opts.links ?? [])
    .map((a) => `<a class="btn ${a.primary ? 'btn-p' : 'btn-s'}" href="${esc(a.href)}" data-testid="${a.testid}">${k(a.key)}</a>`)
    .join('');
  return `<!doctype html>
<html lang="${opts.lang}" data-lang="${opts.lang}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>BhoomiProof</title><style nonce="${opts.nonce}">${CSS}</style></head>
<body><header><b>BhoomiProof</b></header>
<main data-testid="${opts.testid}"><h1>${k(opts.titleKey)}</h1><p>${k(opts.bodyKey)}</p>${links ? `<div class="row">${links}</div>` : ''}
<p class="fine">${k('brand.non_govt_notice')}</p></main></body></html>`;
}
