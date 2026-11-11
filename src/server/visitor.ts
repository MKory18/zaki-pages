// Who is looking at a page, in the few coarse facts the analytics keep: country, device, system, the app it opened in.
// The address itself is never stored; only the country it maps to.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { Reader } from 'mmdb-lib';

let reader: Reader<any> | null | undefined;
function geo() {
  if (reader !== undefined) return reader;
  try {
    // Public-domain (CC0) country ranges from the regional registries, read in memory once.
    const dir = dirname(createRequire(import.meta.url).resolve('@ip-location-db/geo-whois-asn-country-mmdb/package.json'));
    reader = new Reader(readFileSync(join(dir, 'geo-whois-asn-country.mmdb')));
  } catch (e) {
    console.error('[visitor] no country database', e instanceof Error ? e.message : e);
    reader = null;
  }
  return reader;
}

/** Two-letter country of an address, or '' when unknown (local, private, missing database). */
export function countryOf(ip: string): string {
  if (!ip || ip === 'local') return '';
  // clientIp keeps four groups of an IPv6 address; the /64 still maps to one country.
  const addr = ip.includes(':') && !ip.includes('::') && ip.split(':').length < 8 ? `${ip}::` : ip;
  try { return String((geo()?.get(addr) as { country_code?: string } | null)?.country_code ?? '').toUpperCase(); } catch { return ''; }
}

export interface Visitor { device: string; os: string; app: string }

/** Device class, system and the browser or in-app browser, from the user-agent. */
export function parseUa(ua: string): Visitor {
  const device = /ipad|tablet|kindle|silk|playbook|(android(?!.*mobile))/i.test(ua) ? 'tablet' : /mobi|iphone|ipod|android|blackberry|opera mini|iemobile/i.test(ua) ? 'mobile' : 'desktop';
  const os = /iphone|ipad|ipod/i.test(ua) ? 'ios'
    : /android/i.test(ua) ? 'android'
    : /windows/i.test(ua) ? 'windows'
    : /mac os x|macintosh/i.test(ua) ? 'macos'
    : /cros/i.test(ua) ? 'chromeos'
    : /linux/i.test(ua) ? 'linux' : 'other';
  // In-app browsers first: they are where paid traffic lands, and each one also claims to be Safari or Chrome.
  const app = /instagram/i.test(ua) ? 'instagram'
    : /FBAN\/Messenger|MessengerForiOS|\bOrca-Android|FB_IAB\/MESSENGER/i.test(ua) ? 'messenger'
    : /FBAN|FBAV|FB_IAB|FBIOS|\[FB/i.test(ua) ? 'facebook'
    : /musical_ly|BytedanceWebview|TikTok|trill_/i.test(ua) ? 'tiktok'
    : /snapchat/i.test(ua) ? 'snapchat'
    : /whatsapp/i.test(ua) ? 'whatsapp'
    : /telegram/i.test(ua) ? 'telegram'
    : /twitter/i.test(ua) ? 'x'
    : /SamsungBrowser/i.test(ua) ? 'samsung'
    : /EdgA?\/|Edg\//i.test(ua) ? 'edge'
    : /OPR\/|Opera/i.test(ua) ? 'opera'
    : /Firefox|FxiOS/i.test(ua) ? 'firefox'
    : /CriOS|Chrome/i.test(ua) ? 'chrome'
    : /Safari/i.test(ua) ? 'safari' : 'other';
  return { device, os, app };
}
