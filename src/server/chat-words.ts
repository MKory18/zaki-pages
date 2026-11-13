// Reading the customer's words for the two decisions the chat may never guess: confirming and cancelling.
// Pure, so the rules are tested on their own.

export const norm = (s: string) => s.normalize('NFKC').replace(/[ً-ٰٟ]/g, '').replace(/[أإآٱ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه')
  .replace(/ـ/g, '').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();

const AMBIGUOUS = /(^| )(يمكن|ممكن|بلكي|بفكر|خليني فكر|خليني افكر|رح فكر|بعدين|ان شاء الله|انشالله|انشاءالله|ان شالله|مش متاكد|مو متاكد|مانا متاكد|لسا|منشوف|بشوف|رح شوف|مدري|ما بعرف)( |$)/;
const BUT = /(^| )(بس|لكن|بدي غير|غير|عدل|عدلي|بدي بدل)( |$)/;
const NO = /(^| )(لا|لأ|لاء|مو|مش|ما بدي|مابدي)( |$)/;
const YES = /(^| )(اي|ايه|ايوه|ايوا|اكيد|نعم|تمام|موافق|موافقه|اكد|اكدو|اكدولي|اكدلي|اكديه|ابعت|ابعتو|ابعتوه|ابعتيه|ماشي|يلا|اوكي|اوك|ok|okay|yes|صح|صحيح|مزبوط|ثبت|ثبتو|ثبتي)( |$)/;
const CANCEL = /(^| )(الغ\S*|كنسل\S*|ما بدي|مابدي|بطلت|ما عاد بدي|ما رح اخد\S*|لا بدي|بلاها)( |$)/;

/** A clear yes to the confirmation question: no hedge, no "but", no no. */
export function explicitYes(text: string): boolean {
  const t = norm(text);
  return !!t && YES.test(t) && !AMBIGUOUS.test(t) && !BUT.test(t) && !NO.test(t);
}

/** A clear wish to cancel, without a hedge. */
export function explicitCancel(text: string): boolean {
  const t = norm(text);
  return !!t && CANCEL.test(t) && !AMBIGUOUS.test(t);
}

/** The words the model quotes must really be in what the customer wrote. */
export const said = (userText: string, words: string) => { const w = norm(words); return !!w && norm(userText).includes(w); };

/** Whether a reply states this amount (Arabic or Latin digits, any thousands separator). */
export function mentionsAmount(text: string, amount: number): boolean {
  const latin = text.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660)).replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x6f0)).replace(/٫/g, '.').replace(/٬/g, ',');
  return (latin.match(/\d[\d,]*(\.\d+)?/g) ?? []).some((n) => Math.abs(Number(n.replace(/,/g, '')) - amount) < 0.001);
}

/** "[[أزرار: a | b]]" at the end of a reply becomes buttons; the line itself is never shown. */
export function splitQuick(text: string): { text: string; quick: string[] } {
  const m = text.match(/\[\[\s*أزرار\s*:([^\]]*)\]\]\s*$/);
  if (!m) return { text: text.replace(/\[\[[^\]]*$/, '').trim(), quick: [] };
  const quick = m[1].split('|').map((x) => x.trim().slice(0, 40)).filter(Boolean).slice(0, 4);
  return { text: text.slice(0, m.index).trim(), quick };
}
