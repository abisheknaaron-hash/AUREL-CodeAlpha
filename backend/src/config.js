const VALID_SAME_SITE = new Set(['lax', 'strict', 'none']);
const LOCAL_CLIENT_ORIGIN = 'http://localhost:5500';

function normalizeSameSite(value, fallback = 'lax') {
  const normalized = String(value ?? '').trim().toLowerCase() || fallback;
  if (!VALID_SAME_SITE.has(normalized)) {
    throw new Error('COOKIE_SAME_SITE must be one of: lax, strict, none.');
  }
  return normalized;
}

function createCookieOptions(env = process.env) {
  const production = String(env.NODE_ENV || '').trim().toLowerCase() === 'production';
  const sameSite = normalizeSameSite(env.COOKIE_SAME_SITE, production ? 'none' : 'lax');
  const secureSetting = String(env.COOKIE_SECURE ?? '').trim().toLowerCase();
  const secure = production || secureSetting === 'true';

  if (sameSite === 'none' && !secure) {
    throw new Error('COOKIE_SECURE must be true when COOKIE_SAME_SITE is none.');
  }

  return {
    httpOnly: true,
    sameSite,
    secure,
    maxAge: 7 * 864e5,
    path: '/',
  };
}

function parseAllowedOrigins(value, fallback = LOCAL_CLIENT_ORIGIN) {
  const configured = String(value ?? '').trim() || fallback;
  const entries = configured.split(',').map(origin => origin.trim()).filter(Boolean);
  if (!entries.length) throw new Error('CLIENT_URL must include at least one allowed origin.');

  return [...new Set(entries.map(entry => {
    let parsed;
    try {
      parsed = new URL(entry);
    } catch {
      throw new Error('CLIENT_URL must contain valid HTTP or HTTPS origins.');
    }
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password ||
        parsed.pathname !== '/' || parsed.search || parsed.hash) {
      throw new Error('CLIENT_URL entries must be HTTP or HTTPS origins without paths.');
    }
    return parsed.origin;
  }))];
}

function getTrustProxySetting(env = process.env) {
  // Render places one trusted reverse proxy in front of the Node service.
  return String(env.NODE_ENV || '').trim().toLowerCase() === 'production' ? 1 : false;
}

module.exports = { createCookieOptions, getTrustProxySetting, normalizeSameSite, parseAllowedOrigins };
