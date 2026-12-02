import type { MiddlewareHandler } from 'hono';
import { secureHeaders } from 'hono/secure-headers';

/**
 * Response headers for the dashboard, the sign-in page and the OAuth pages.
 *
 * The page shows text written by agents and plugins. It is rendered as text,
 * and this policy is the second line: only scripts served by this server run,
 * nothing may frame the dashboard (a consent or approval button cannot be
 * overlaid on another site), and nothing loads from elsewhere. Inline styles
 * stay allowed for the server-rendered sign-in and consent pages; plugin
 * figures are SVG shown through `<img src="data:…">`, recordings play from
 * `blob:` URLs.
 *
 * No `form-action`: the OAuth consent form posts here and is then redirected
 * to the client's own redirect URI, which browsers treat as a form target.
 */
export function securityHeaders(): MiddlewareHandler {
  return secureHeaders({
    contentSecurityPolicy: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", 'data:', 'blob:'],
      mediaSrc: ["'self'", 'blob:'],
      connectSrc: ["'self'"],
      workerSrc: ["'self'"],
      objectSrc: ["'none'"],
      baseUri: ["'self'"],
      frameAncestors: ["'none'"],
    },
    xFrameOptions: 'DENY',
    referrerPolicy: 'same-origin',
    // Browsers ignore this over plain HTTP; behind a tunnel it keeps them on HTTPS.
    strictTransportSecurity: 'max-age=15552000',
    crossOriginResourcePolicy: 'same-origin',
    crossOriginOpenerPolicy: 'same-origin',
  });
}
