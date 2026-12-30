const crypto = require('node:crypto');

// Hash both sides first so timingSafeEqual always compares equal-length buffers and the
// comparison time does not reveal the length or content of the expected value.
const digest = (value) => crypto.createHash('sha256').update(value, 'utf8').digest();
const safeEqual = (a, b) => crypto.timingSafeEqual(digest(a), digest(b));

function parseBasicHeader(header) {
  if (typeof header !== 'string') return null;
  const match = /^Basic ([A-Za-z0-9+/=]+)$/i.exec(header.trim());
  if (!match) return null;
  const decoded = Buffer.from(match[1], 'base64').toString('utf8');
  const colon = decoded.indexOf(':');
  if (colon < 0) return null;
  return { username: decoded.slice(0, colon), password: decoded.slice(colon + 1) };
}

/** Express middleware: HTTP Basic Authentication against one configured username/password. */
function basicAuth({ username, password }) {
  if (!username || !password) throw new Error('basicAuth needs a username and a password');
  return (req, res, next) => {
    const supplied = parseBasicHeader(req.headers.authorization);
    // Evaluate both comparisons every time (no early exit) to keep timing uniform.
    const userOk = safeEqual(supplied ? supplied.username : '', username);
    const passOk = safeEqual(supplied ? supplied.password : '', password);
    if (supplied && userOk && passOk) return next();

    res.set('WWW-Authenticate', 'Basic realm="IT Monitor", charset="UTF-8"');
    res.set('Cache-Control', 'no-store');
    return res.status(401).json({ error: 'Authentication required' });
  };
}

module.exports = { basicAuth, parseBasicHeader };
