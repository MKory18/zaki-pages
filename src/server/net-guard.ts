import { isIP } from 'node:net';

// Which addresses the server will fetch a picture from: never one inside its own network.
const PRIVATE_V4: [string, number][] = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4],
];
const v4 = (ip: string) => ip.split('.').reduce((n, p) => ((n << 8) + Number(p)) >>> 0, 0);
const inRange = (ip: string, base: string, bits: number) => {
  const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
  return ((v4(ip) & mask) >>> 0) === ((v4(base) & mask) >>> 0);
};

/** Loopback, private, link-local, carrier-grade NAT and the like. Anything that is not an address counts as private. */
export function isPrivateAddress(ip: string): boolean {
  const v = isIP(ip);
  if (v === 4) return PRIVATE_V4.some(([b, bits]) => inRange(ip, b, bits));
  if (v === 6) {
    const x = ip.toLowerCase();
    if (x === '::1' || x === '::') return true;
    if (/^f[cd]/.test(x) || /^fe[89ab]/.test(x)) return true;
    const mapped = /::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(x);
    return mapped ? isPrivateAddress(mapped[1]) : false;
  }
  return true;
}
