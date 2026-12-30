const { test } = require('node:test');
const assert = require('node:assert/strict');
const { validateConfig } = require('../src/config');

const base = { isProduction: true, authDisabled: false, auth: { username: 'admin', password: 'a-long-enough-password' }, mongoUri: 'mongodb+srv://u:p@cluster.example.mongodb.net/db', minPasswordLength: 12 };

test('config: a complete production configuration is accepted', () => {
  assert.doesNotThrow(() => validateConfig(base));
});

test('config: production refuses missing credentials, short passwords, AUTH_DISABLED and missing MONGO_URI', () => {
  assert.throws(() => validateConfig({ ...base, auth: null }), /BASIC_AUTH_USER and BASIC_AUTH_PASSWORD/);
  assert.throws(() => validateConfig({ ...base, auth: { username: 'a', password: 'short' } }), /at least 12/);
  assert.throws(() => validateConfig({ ...base, authDisabled: true }), /not allowed when NODE_ENV=production/);
  assert.throws(() => validateConfig({ ...base, mongoUri: '' }), /MONGO_URI/);
});

test('config: development may opt out of auth explicitly, but not by omission', () => {
  assert.doesNotThrow(() => validateConfig({ ...base, isProduction: false, authDisabled: true, auth: null }));
  assert.throws(() => validateConfig({ ...base, isProduction: false, auth: null }), /BASIC_AUTH/);
});
