import { existsSync } from 'node:fs';

if (existsSync('.env') && !process.env.ZP_NO_DOTENV) process.loadEnvFile('.env');

function need(name: string, min = 1): string {
  const v = process.env[name];
  if (!v || v.length < min) {
    // A missing key must stop the boot: falling back to a constant would make tokens forgeable.
    console.error(`[config] ${name} is required${min > 1 ? ` (at least ${min} chars)` : ''}. Run: npm run setup`);
    process.exit(1);
  }
  return v;
}

export const config = {
  port: Number(process.env.PORT ?? 4000),
  publicBase: (process.env.PUBLIC_BASE_URL ?? 'http://localhost:4000').replace(/\/$/, ''),
  production: process.env.NODE_ENV === 'production',
  dataDir: process.env.DATA_DIR ?? 'data',
  appKey: need('APP_ENCRYPTION_KEY', 32),
  // OMS_API_BASE is the name the media-buyer contract uses (contracts/pages-mediabuyer.v1.json); either works.
  omsBase: (process.env.OMS_BASE_URL || process.env.OMS_API_BASE || need('OMS_BASE_URL')).replace(/\/$/, ''),
  /** The environment's OMS token. Optional: the owner can paste the system token in «الإعدادات» instead (oms-token.ts). */
  omsKey: process.env.OMS_API_KEY ?? '',
  /** How long the ad a visitor came from is remembered (the `zp_attr` cookie), in days. Not a secret. */
  attributionCookieDays: Math.min(90, Math.max(1, Math.floor(Number(process.env.ATTRIBUTION_COOKIE_DAYS) || 7))),
  omsWebhookSecret: need('OMS_WEBHOOK_SECRET', 16),
  trustProxy: process.env.TRUST_PROXY === 'true',
  trustProxyHops: Math.min(8, Math.max(1, Number(process.env.TRUST_PROXY_HOPS ?? 1))),
  edgeIpv4: process.env.EDGE_IPV4 ?? '',
  edgeCname: process.env.EDGE_CNAME ?? '',
  metaGraphBase: process.env.META_GRAPH_BASE ?? 'https://graph.facebook.com/v21.0',
  tiktokEventsBase: process.env.TIKTOK_EVENTS_BASE ?? 'https://business-api.tiktok.com/open_api/v1.3',
  snapEventsBase: process.env.SNAP_EVENTS_BASE ?? 'https://tr.snapchat.com/v3',
  googleCollectBase: process.env.GOOGLE_COLLECT_BASE ?? 'https://www.google-analytics.com',
  telegramApiBase: process.env.TELEGRAM_API_BASE ?? 'https://api.telegram.org',
  bootstrapEmail: process.env.ADMIN_EMAIL ?? '',
  bootstrapPassword: process.env.ADMIN_PASSWORD ?? '',
  jobMs: Number(process.env.ZP_JOB_MS ?? 10_000),
  // How often the staff's replies from the OMS inbox are read (contract §11), while some conversation is recent.
  chatPullMs: Number(process.env.ZP_CHAT_PULL_MS ?? 3000),
  // The order-confirmation chat, on any OpenAI-compatible endpoint. Without a key the chat stays off on every page.
  aiKey: process.env.AI_API_KEY ?? '',
  aiBase: (process.env.AI_BASE_URL || 'https://glm.erv.zakiai.io/v1').replace(/\/$/, ''),
  /** Empty: the first model the endpoint lists. */
  aiModel: process.env.AI_MODEL ?? '',
};

export const primaryHost = new URL(config.publicBase).host;
