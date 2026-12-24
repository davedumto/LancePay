/**
 * Middleware Architecture & Security Header Policy
 *
 * This middleware splits handling between API routes and HTML page routes:
 * - API Routes (/api/*): Protected by rate limiting and strict API security headers
 *   (X-Content-Type-Options, X-Frame-Options, HSTS, Permissions-Policy). HTML CSP and
 *   nonce generation are omitted to avoid unnecessary computation and header noise.
 * - Page Routes: Enforce full HTML Content-Security-Policy (CSP) with dynamic per-request
 *   cryptographic nonces for script execution, Privy authentication and embedded wallet
 *   origins, configured Horizon RPC endpoints, and frame protection.
 */

import { NextRequest, NextResponse } from 'next/server';
import { checkRequestRateLimit, rateLimitExceededBody, rateLimitHeaders } from '@/lib/rate-limit';
import { resolveRequestId } from '@/lib/request-id';
import {
  API_VERSION_HEADER,
  RESOLVED_API_VERSION_HEADER,
  deprecationHeadersFor,
  resolveApiVersion,
} from '@/lib/api-versions';

const PRIVY_AUTH_ORIGINS = [
  'https://auth.privy.io',
  'https://*.privy.io',
  'wss://*.privy.io',
];

const PRIVY_FRAME_ORIGINS = [
  'https://auth.privy.io',
  'https://*.privy.io',
  'https://verify.privy.io',
];

function getCustomHorizonOrigin(): string | null {
  const customHorizon = process.env.NEXT_PUBLIC_STELLAR_HORIZON_URL;
  if (!customHorizon) return null;
  try {
    const url = new URL(customHorizon);
    return url.origin;
  } catch {
    return null;
  }
}

function applyCommonSecurityHeaders(response: NextResponse) {
  response.headers.set('X-Content-Type-Options', 'nosniff');
  response.headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  response.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');

  if (process.env.NODE_ENV === 'production') {
    response.headers.set(
      'Strict-Transport-Security',
      'max-age=63072000; includeSubDomains; preload'
    );
  }
}

function applyApiSecurityHeaders(response: NextResponse) {
  applyCommonSecurityHeaders(response);
  response.headers.set('X-Frame-Options', 'DENY');
}

function applyPageSecurityHeaders(response: NextResponse, nonce: string) {
  applyCommonSecurityHeaders(response);
  response.headers.set('X-Frame-Options', 'SAMEORIGIN');

  const connectSrcList = [
    "'self'",
    'https://horizon.stellar.org',
    'https://horizon-testnet.stellar.org',
    'https://*.moonpay.com',
    ...PRIVY_AUTH_ORIGINS,
  ];

  const customHorizon = getCustomHorizonOrigin();
  if (customHorizon && !connectSrcList.includes(customHorizon)) {
    connectSrcList.push(customHorizon);
  }

  const frameSrcList = [
    "'self'",
    'https://*.moonpay.com',
    'https://*.stellar.org',
    ...PRIVY_FRAME_ORIGINS,
  ];

  const csp = [
    "default-src 'self'",
    `frame-src ${frameSrcList.join(' ')}`,
    `connect-src ${connectSrcList.join(' ')}`,
    `script-src 'self' 'nonce-${nonce}'`,
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "img-src 'self' data: https: blob:",
    "font-src 'self' data: https://fonts.gstatic.com",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "report-uri /api/csp-report",
  ].join('; ');

  response.headers.set('Content-Security-Policy', csp);
  response.headers.set('x-nonce', nonce);
}

function applyRateLimitHeaders(
  response: NextResponse,
  params: {
    limit: number;
    remaining: number;
    resetAt: number;
    policyId: string;
  }
) {
  response.headers.set('X-RateLimit-Limit', String(params.limit));
  response.headers.set('X-RateLimit-Remaining', String(params.remaining));
  response.headers.set('X-RateLimit-Reset', String(Math.floor(params.resetAt / 1000)));
  response.headers.set('X-RateLimit-Policy', params.policyId);
}

function isProtectedDashboardRoute(pathname: string): boolean {
  return pathname === '/dashboard' || pathname.startsWith('/dashboard/');
}

function isPrivyConfigured(): boolean {
  const appId = process.env.NEXT_PUBLIC_PRIVY_APP_ID || '';
  return Boolean(appId && appId !== 'YOUR_PRIVY_APP_ID_HERE' && appId.startsWith('clp'));
}

function hasPrivyAuthCookie(request: NextRequest): boolean {
  return Boolean(
    request.cookies.get('privy-token')?.value ||
    request.cookies.get('privy-session')?.value
  );
}

export function middleware(request: NextRequest) {
  const isApiRoute = request.nextUrl.pathname.startsWith('/api');
  const rateLimit = checkRequestRateLimit(request);
  const requestId = resolveRequestId(request.headers.get('x-request-id'));
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set('x-request-id', requestId);

  if (rateLimit && !rateLimit.allowed) {
    const retryAfterSeconds = Math.max(
      1,
      Math.ceil((rateLimit.resetAt - Date.now()) / 1000)
    );

    const blocked = NextResponse.json(
      rateLimitExceededBody(rateLimit),
      {
        status: 429,
        headers: rateLimitHeaders(rateLimit),
      }
    );
    blocked.headers.set('Retry-After', String(retryAfterSeconds));
    blocked.headers.set('x-request-id', requestId);
    applyRateLimitHeaders(blocked, rateLimit);

    if (isApiRoute) {
      applyApiSecurityHeaders(blocked);
    } else {
      const nonce = crypto.randomUUID();
      applyPageSecurityHeaders(blocked, nonce);
    }
    return blocked;
  }

  if (isApiRoute) {
    const versionResolution = resolveApiVersion(request.headers.get(API_VERSION_HEADER));

    if (!versionResolution.ok) {
      const invalidVersion = NextResponse.json(
        { error: versionResolution.error },
        { status: 400 }
      );
      invalidVersion.headers.set('x-request-id', requestId);
      applyApiSecurityHeaders(invalidVersion);
      return invalidVersion;
    }

    const { version, info } = versionResolution.result;
    requestHeaders.set(RESOLVED_API_VERSION_HEADER, version);

    const response = NextResponse.next({
      request: { headers: requestHeaders },
    });
    response.headers.set('x-request-id', requestId);
    response.headers.set(RESOLVED_API_VERSION_HEADER, version);
    for (const [key, value] of Object.entries(deprecationHeadersFor(info))) {
      response.headers.set(key, value);
    }
    if (rateLimit) {
      applyRateLimitHeaders(response, rateLimit);
    }
    applyApiSecurityHeaders(response);
    return response;
  }

  const nonce = crypto.randomUUID();
  requestHeaders.set('x-nonce', nonce);

  if (
    isProtectedDashboardRoute(request.nextUrl.pathname) &&
    isPrivyConfigured() &&
    !hasPrivyAuthCookie(request)
  ) {
    const loginUrl = new URL('/login', request.url);
    const redirectResponse = NextResponse.redirect(loginUrl);
    applyPageSecurityHeaders(redirectResponse, nonce);
    redirectResponse.headers.set('x-request-id', requestId);
    return redirectResponse;
  }

  const response = NextResponse.next({
    request: { headers: requestHeaders },
  });

  if (rateLimit) {
    const { 'Retry-After': _retryAfter, ...headers } = rateLimitHeaders(rateLimit);
    for (const [key, value] of Object.entries(headers)) {
      response.headers.set(key, value);
    }
  }
  applyPageSecurityHeaders(response, nonce);
  response.headers.set('x-request-id', requestId);

  return response;
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
};
