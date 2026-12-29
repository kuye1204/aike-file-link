#!/usr/bin/env node
// Issue a signed HS256 bearer token. Secret is read from FILE_LINK_TOKEN_SECRET and never printed.
import { signToken } from '../src/core/auth.mjs';

function arg(name, fallback = '') {
  const index = process.argv.indexOf(name);
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

const secret = process.env.FILE_LINK_TOKEN_SECRET || '';
if (secret.length < 16) {
  console.error('FILE_LINK_TOKEN_SECRET (>=16 characters) is required.');
  process.exit(1);
}
const sub = arg('--sub', '');
if (!sub) {
  console.error('Usage: npm run token -- --sub <id> [--name <display name>] [--roles admin|member] [--ttl <seconds>]');
  process.exit(1);
}
const roles = arg('--roles', 'member').split(',').map((role) => role.trim()).filter(Boolean);
const token = signToken({
  secret,
  sub,
  name: arg('--name', sub),
  roles,
  ttlSeconds: Number(arg('--ttl', '3600')) || 3600,
});
console.log(token);
