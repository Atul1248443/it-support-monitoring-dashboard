// SSRF protection for every outbound request the server makes on behalf of a user-supplied URL.
//
// Defences, in order:
//   1. Only http: / https: URLs, no embedded credentials, no malformed hosts.
//   2. Literal IPs and well-known internal host names are rejected before any DNS lookup.
//   3. The host name is resolved ONCE, every returned address is checked, and the request is then
//      made to that exact validated address (DNS pinning), so a second, different DNS answer
//      ("DNS rebinding") can never be used.
//   4. Redirects are followed manually and every hop goes through steps 1-3 again.
//   5. Overall deadline, redirect limit and response size limit.
const dns = require('node:dns');
const net = require('node:net');
const http = require('node:http');
const https = require('node:https');

// ---------------------------------------------------------------------------------------------
// Errors. `code` is stable, `message` is safe to show to a user (no internal details).
// ---------------------------------------------------------------------------------------------
class SsrfError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'SsrfError';
    this.code = code;
  }
}

const MESSAGES = {
  INVALID_URL: 'The URL is not valid',
  UNSAFE_PROTOCOL: 'Only http:// and https:// URLs are allowed',
  CREDENTIALS_IN_URL: 'URLs containing a username or password are not allowed',
  BLOCKED_ADDRESS: 'The URL points to a blocked (local, private or reserved) address',
  TOO_MANY_REDIRECTS: 'Too many redirects',
  BAD_REDIRECT: 'The server sent an invalid redirect',
  TIMEOUT: 'The request timed out',
  TOO_LARGE: 'The response was too large',
  DNS_FAILED: 'The host name could not be resolved',
  CONNECTION_REFUSED: 'The connection was refused',
  CONNECTION_FAILED: 'The connection failed',
  TLS_FAILED: 'The TLS/HTTPS handshake failed',
};
const fail = (code, message) => new SsrfError(code, message || MESSAGES[code]);

/** Codes that mean "this URL must never be requested" (as opposed to "the target is down"). */
const UNSAFE_CODES = new Set(['INVALID_URL', 'UNSAFE_PROTOCOL', 'CREDENTIALS_IN_URL', 'BLOCKED_ADDRESS']);
const isUnsafeUrlError = (err) => err instanceof SsrfError && UNSAFE_CODES.has(err.code);

// ---------------------------------------------------------------------------------------------
// Blocked address ranges
// ---------------------------------------------------------------------------------------------
// Two separate lists: Node's BlockList treats IPv4 addresses as IPv4-mapped IPv6 when checking IPv6 rules,
// so one shared list would make the IPv6 ranges below match every IPv4 address.
const blocked4 = new net.BlockList();
const blocked6 = new net.BlockList();
const v4 = (network, prefix) => blocked4.addSubnet(network, prefix, 'ipv4');
const v6 = (network, prefix) => blocked6.addSubnet(network, prefix, 'ipv6');

v4('0.0.0.0', 8); //          "this" network
v4('10.0.0.0', 8); //         private
v4('100.64.0.0', 10); //      carrier-grade NAT
v4('127.0.0.0', 8); //        loopback
v4('169.254.0.0', 16); //     link-local (cloud metadata lives at 169.254.169.254)
v4('172.16.0.0', 12); //      private
v4('192.0.0.0', 24); //       IETF protocol assignments
v4('192.0.2.0', 24); //       documentation
v4('192.88.99.0', 24); //     6to4 relay (deprecated)
v4('192.168.0.0', 16); //     private
v4('198.18.0.0', 15); //      benchmarking
v4('198.51.100.0', 24); //    documentation
v4('203.0.113.0', 24); //     documentation
v4('224.0.0.0', 4); //        multicast
v4('240.0.0.0', 4); //        reserved + broadcast (255.255.255.255)

v6('::', 96); //              unspecified, loopback and deprecated IPv4-compatible addresses
v6('::ffff:0:0', 96); //      IPv4-mapped (blocked wholesale; public hosts never resolve to these)
v6('64:ff9b::', 96); //       NAT64 (embeds an IPv4 address)
v6('64:ff9b:1::', 48); //     local-use NAT64
v6('100::', 64); //           discard-only
v6('2001::', 23); //          IETF protocol assignments (includes Teredo)
v6('2001:db8::', 32); //      documentation
v6('2002::', 16); //          6to4 (embeds an IPv4 address)
v6('fc00::', 7); //           unique local
v6('fe80::', 10); //          link-local
v6('fec0::', 10); //          deprecated site-local
v6('ff00::', 8); //           multicast

/** True if the (already syntactically valid) IP literal is not safe to connect to. */
function isBlockedIp(ip) {
  const family = net.isIP(ip);
  if (!family) return true; // not an IP at all: refuse rather than guess
  return family === 4 ? blocked4.check(ip, 'ipv4') : blocked6.check(ip, 'ipv6');
}

const BLOCKED_HOST_SUFFIXES = ['.localhost', '.local', '.internal', '.localdomain', '.home.arpa', '.lan', '.intranet', '.corp'];

function isBlockedHostname(hostname) {
  const h = hostname.toLowerCase().replace(/\.$/, '');
  if (h === 'localhost' || h === 'ip6-localhost' || h === 'ip6-loopback') return true;
  return BLOCKED_HOST_SUFFIXES.some((suffix) => h.endsWith(suffix));
}

// ---------------------------------------------------------------------------------------------
// Test hooks. Local test servers live on 127.0.0.1, which is (correctly) blocked. Tests can lift
// the block for specific addresses with setTestOverrides(); this throws in production and is not
// reachable from the API or from environment variables.
// ---------------------------------------------------------------------------------------------
const overrides = { allowAddresses: new Set(), resolver: null };

function setTestOverrides(next = {}) {
  if (process.env.NODE_ENV === 'production') throw new Error('SSRF test overrides are disabled in production');
  overrides.allowAddresses = new Set(next.allowAddresses || []);
  overrides.resolver = next.resolver || null;
}

const defaultResolver = (hostname) => dns.promises.lookup(hostname, { all: true, verbatim: true });
const resolveHost = (hostname) => (overrides.resolver || defaultResolver)(hostname);
const addressIsBlocked = (ip) => !overrides.allowAddresses.has(ip) && isBlockedIp(ip);

// ---------------------------------------------------------------------------------------------
// URL validation
// ---------------------------------------------------------------------------------------------

/**
 * Synchronous checks that need no network: syntax, protocol, credentials, literal IPs and
 * internal host names. Returns the parsed URL. Throws SsrfError.
 */
function parseSafeUrl(input) {
  if (typeof input !== 'string' || input.length === 0 || input.length > 2048) throw fail('INVALID_URL');
  let url;
  try {
    url = new URL(input.trim());
  } catch {
    throw fail('INVALID_URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw fail('UNSAFE_PROTOCOL');
  if (url.username || url.password) throw fail('CREDENTIALS_IN_URL');
  if (!url.hostname) throw fail('INVALID_URL');

  // The WHATWG parser already normalises 2130706433, 0x7f.1, 127.1 ... to dotted decimal.
  const host = url.hostname.startsWith('[') ? url.hostname.slice(1, -1) : url.hostname;
  if (net.isIP(host)) {
    if (addressIsBlocked(host)) throw fail('BLOCKED_ADDRESS');
  } else if (isBlockedHostname(host)) {
    throw fail('BLOCKED_ADDRESS');
  }
  return url;
}

/**
 * Resolve the host once and validate every address it maps to. Returns { address, family }
 * of the address that must be used for the connection.
 */
async function resolveAndValidate(url) {
  const host = url.hostname.startsWith('[') ? url.hostname.slice(1, -1) : url.hostname;
  const literalFamily = net.isIP(host);
  if (literalFamily) return { address: host, family: literalFamily };

  let records;
  try {
    records = await resolveHost(host);
  } catch {
    throw fail('DNS_FAILED');
  }
  if (!Array.isArray(records) || records.length === 0) throw fail('DNS_FAILED');
  // If ANY answer is internal, refuse the whole host: it could be a rebinding / split-horizon trick.
  if (records.some((r) => addressIsBlocked(r.address))) throw fail('BLOCKED_ADDRESS');
  return { address: records[0].address, family: records[0].family || net.isIP(records[0].address) };
}

/** Full pre-flight check (syntax + DNS). Throws SsrfError; resolves to the parsed URL. */
async function assertSafeUrl(input) {
  const url = parseSafeUrl(input);
  await resolveAndValidate(url);
  return url;
}

// ---------------------------------------------------------------------------------------------
// Safe fetch
// ---------------------------------------------------------------------------------------------
const DEFAULTS = {
  timeoutMs: 5000, //      deadline for the whole call, redirects included
  maxRedirects: 3,
  maxBytes: 1024 * 1024, // 1 MiB (only enforced when the body is read)
};

function mapNetworkError(err) {
  const code = err && err.code;
  if (code === 'ECONNREFUSED') return fail('CONNECTION_REFUSED');
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return fail('DNS_FAILED');
  if (typeof code === 'string' && (code.startsWith('ERR_TLS') || code.startsWith('ERR_SSL') || /CERT|SELF_SIGNED|TLS|SSL/.test(code))) {
    return fail('TLS_FAILED');
  }
  return fail('CONNECTION_FAILED');
}

/** One request to an already validated address. Resolves with the response (body NOT consumed). */
function requestOnce(url, target, remainingMs) {
  return new Promise((resolve, reject) => {
    const client = url.protocol === 'https:' ? https : http;
    let hardTimer;
    const req = client.request(
      {
        protocol: url.protocol,
        hostname: url.hostname.startsWith('[') ? url.hostname.slice(1, -1) : url.hostname, // Host header + TLS name
        port: url.port || undefined,
        path: `${url.pathname}${url.search}`,
        method: 'GET',
        headers: { 'User-Agent': 'it-support-monitor/1.0', Accept: '*/*', 'Accept-Encoding': 'identity' },
        agent: false,
        timeout: remainingMs,
        // DNS pinning: connect to the address we validated, never to a fresh DNS answer.
        lookup: (_host, options, callback) => {
          if (options && options.all) callback(null, [{ address: target.address, family: target.family }]);
          else callback(null, target.address, target.family);
        },
      },
      (res) => {
        clearTimeout(hardTimer);
        resolve(res);
      }
    );
    // Hard cap on connecting + waiting for headers (the socket "timeout" option only covers idle sockets).
    hardTimer = setTimeout(() => req.destroy(fail('TIMEOUT')), Math.max(1, remainingMs));
    req.on('timeout', () => req.destroy(fail('TIMEOUT')));
    req.on('error', (err) => {
      clearTimeout(hardTimer);
      reject(err instanceof SsrfError ? err : mapNetworkError(err));
    });
    req.end();
  });
}

/** Read at most maxBytes of the body. Rejects with TOO_LARGE as soon as the limit is crossed. */
function readLimited(res, maxBytes) {
  return new Promise((resolve, reject) => {
    const declared = Number(res.headers['content-length']);
    if (Number.isFinite(declared) && declared > maxBytes) {
      res.destroy();
      return reject(fail('TOO_LARGE'));
    }
    const chunks = [];
    let size = 0;
    res.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(fail('TOO_LARGE')); // reject first: destroy() may synchronously emit "aborted"/"error"
        res.destroy();
      } else {
        chunks.push(chunk);
      }
    });
    res.on('end', () => resolve(Buffer.concat(chunks)));
    res.on('error', (err) => reject(err instanceof SsrfError ? err : mapNetworkError(err)));
    res.on('aborted', () => reject(fail('CONNECTION_FAILED')));
  });
}

/**
 * GET a user-supplied URL safely.
 *
 * options.bodyMode: 'discard' (default; only status and headers are needed, the connection is
 *                   closed right after the headers arrive, so no body bytes are read at all) or
 *                   'buffer' (body is read, capped at maxBytes, returned as result.body).
 *
 * Resolves { status, headers, finalUrl, redirects, body? }. Rejects with SsrfError only.
 */
async function safeFetch(input, options = {}) {
  const { timeoutMs, maxRedirects, maxBytes } = { ...DEFAULTS, ...options };
  const bodyMode = options.bodyMode || 'discard';
  const deadline = Date.now() + timeoutMs;
  let current = input;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw fail('TIMEOUT');

    const url = parseSafeUrl(current); // every hop is re-validated from scratch
    const target = await withDeadline(resolveAndValidate(url), deadline);
    const res = await withDeadline(requestOnce(url, target, deadline - Date.now()), deadline, (late) => late.destroy());

    if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
      res.destroy();
      try {
        current = new URL(res.headers.location, url).toString(); // relative redirects resolve against this hop
      } catch {
        throw fail('BAD_REDIRECT');
      }
      continue;
    }

    const result = { status: res.statusCode, headers: res.headers, finalUrl: url.toString(), redirects: hop };
    if (bodyMode === 'buffer') {
      result.body = await withDeadline(readLimited(res, maxBytes), deadline, undefined, () => res.destroy());
    } else {
      res.destroy(); // headers are all we need
    }
    return result;
  }
  throw fail('TOO_MANY_REDIRECTS');
}

/** Reject with TIMEOUT if `promise` has not settled by `deadline` (epoch ms). */
function withDeadline(promise, deadline, onLateValue, onTimeout) {
  const ms = Math.max(0, deadline - Date.now());
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      if (onTimeout) onTimeout();
      reject(fail('TIMEOUT'));
    }, ms);
  });
  const wrapped = promise.then((value) => {
    if (onLateValue && Date.now() > deadline) onLateValue(value);
    return value;
  });
  return Promise.race([wrapped, timeout]).finally(() => clearTimeout(timer));
}

module.exports = {
  SsrfError,
  MESSAGES,
  isBlockedIp,
  isBlockedHostname,
  isUnsafeUrlError,
  parseSafeUrl,
  assertSafeUrl,
  safeFetch,
  setTestOverrides,
};
