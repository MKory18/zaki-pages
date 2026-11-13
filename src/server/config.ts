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
  omsBase: need('OMS_BASE_URL').replace(/\/$/, ''),
  omsKey: need('OMS_API_KEY'),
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
  // The order-confirmation chat. Without a key the chat stays off on every page.
  anthropicKey: process.env.ANTHROPIC_API_KEY ?? '',
  anthropicModel: process.env.ANTHROPIC_MODEL || 'claude-opus-5-5',
  anthropicBase: process.env.ANTHROPIC_BASE_URL || undefined,
  anthropicEffort: (['low', 'medium', 'high'].includes(process.env.ANTHROPIC_EFFORT ?? '') ? process.env.ANTHROPIC_EFFORT : 'low') as 'low' | 'medium' | 'high',
  // Server-side refusal fallback (beta). Off for a proxy or model that rejects the field.
  anthropicFallback: process.env.ANTHROPIC_FALLBACK !== 'off',
};

export const primaryHost = new URL(config.publicBase).host;
