// Must be the first import of main.tsx. Zod probes eval while schemas are being
// constructed at import time, and the admin CSP (rightly) forbids eval.
import { z } from 'zod';
z.config({ jitless: true });
