// Real main.js, Nest controllers/pipes/guards, PostgreSQL, and TCP HTTP. No mocks.
const { before, after, test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const { once } = require('node:events');
const { createServer } = require('node:net');
const { randomUUID } = require('node:crypto');
const { resolve } = require('node:path');
const { Client } = require('pg');
const jwt = require('jsonwebtoken');
require('dotenv').config({ quiet: true });

const root = resolve(__dirname, '../..');
const runId = `http-e2e-${randomUUID()}`;
const secret = `e2e-only-${randomUUID()}`;
const password = 'E2ePassword123!';
// Optional: run the API with the Redis read cache enabled (CI sets this; see .github/workflows/ci.yml).
const redisUrl = process.env.E2E_REDIS_URL || '';
let db, dbUrl, server, base, origin, alice, bob;
let dbConnected = false;
let mainLogs = () => '';
const extraServers = [];

async function freePort() {
  const socket = createServer();
  await new Promise((ok, fail) => { socket.once('error', fail); socket.listen(0, '127.0.0.1', ok); });
  const port = socket.address().port;
  await new Promise(ok => socket.close(ok));
  return port;
}

/** Starts dist/main.js and waits for the readiness probe (GET /health/ready -> 200). */
async function startApp({ connectionString, redisUrl: cacheUrl, extraEnv = {} }) {
  const port = await freePort();
  const appOrigin = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ['dist/main.js'], {
    cwd: root, env: { ...process.env, DATABASE_URL: connectionString, NODE_ENV: 'test', PORT: String(port),
      JWT_ACCESS_SECRET: secret, JWT_ACCESS_TTL: '15m', BCRYPT_ROUNDS: '4', REDIS_URL: cacheUrl,
      CACHE_TTL_SECONDS: '60', LOG_FORMAT: 'json', ...extraEnv },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let spawnError;
  let logs = '';
  child.on('error', error => { spawnError = error; });
  for (const stream of [child.stdout, child.stderr]) {
    stream.on('data', chunk => { logs = (logs + chunk).slice(-200000); });
  }
  const deadline = Date.now() + 30000;
  let ready = false;
  while (Date.now() < deadline) {
    if (spawnError) throw spawnError;
    if (child.exitCode !== null || child.signalCode !== null) throw new Error(`App exited during startup:\n${logs}`);
    try {
      const r = await fetch(`${appOrigin}/health/ready`, { signal: AbortSignal.timeout(1000) });
      if (r.status === 200) { ready = true; break; }
    } catch { /* wait for the real listener */ }
    await new Promise(ok => setTimeout(ok, 150));
  }
  assert.ok(ready, `App did not become ready:\n${logs}`);
  return { server: child, base: `${appOrigin}/api/v1`, origin: appOrigin, logs: () => logs };
}

async function stopApp(child) {
  // A child killed by a signal has exitCode === null and signalCode set (always the case on
  // Windows), so check both: waiting for 'exit' on an already-dead child would hang forever.
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, 'exit');
  child.kill('SIGTERM');
  const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
  try { await exited; } finally { clearTimeout(timer); }
}

/** Walks every page of the statement through nextCursor. */
async function allHistory(accountId, token, query = '') {
  const pages = [];
  let cursor;
  do {
    const qs = new URLSearchParams(query);
    if (cursor) qs.set('cursor', cursor);
    const page = await http(`/accounts/${accountId}/transactions?${qs}`, { token });
    assert.deepEqual(Object.keys(page.pagination).sort(), ['hasMore', 'limit', 'nextCursor']);
    assert.equal(page.pagination.hasMore, page.pagination.nextCursor !== null);
    pages.push(page);
    cursor = page.pagination.nextCursor;
    assert.ok(pages.length < 100, 'cursor pagination must terminate');
  } while (cursor);
  return { pages, items: pages.flatMap(page => page.data) };
}

async function http(path, { method = 'GET', body, token, headers = {}, status = 200, code } = {}) {
  const response = await fetch(`${base}${path}`, {
    method, signal: AbortSignal.timeout(10000),
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  assert.equal(response.status, status, `${method} ${path}: ${text}`);
  assert.match(response.headers.get('x-request-id') || '', /^[0-9a-f-]{36}$/i);
  if (status === 204) {
    assert.equal(text, '');
    return;
  }
  assert.match(response.headers.get('content-type'), /application\/json/);
  const envelope = JSON.parse(text);
  assert.equal(envelope.success, status < 400);
  assert.equal(envelope.meta.requestId, response.headers.get('x-request-id'));
  if (status >= 400) {
    assert.equal(typeof envelope.error.message, 'string');
    assert.equal(typeof envelope.error.code, 'string');
    assert.equal(envelope.data, undefined);
    assert.equal(envelope.error.stack, undefined);
    if (code) assert.equal(envelope.error.code, code);
  } else {
    assert.ok(Object.hasOwn(envelope, 'data'));
    assert.equal(envelope.error, undefined);
  }
  return envelope;
}

async function register(name) {
  const email = `${runId}-${name}@example.test`;
  const body = { email, fullName: `E2E ${name}`, password, confirmPassword: password };
  const registered = await http('/auth/register', { method: 'POST', body, status: 201 });
  assert.equal(registered.data.email, email);
  assert.equal(registered.data.passwordHash, undefined);
  assert.equal(registered.data.password, undefined);
  const login = await http('/auth/login', { method: 'POST', body: { email, password } });
  assert.equal(login.data.user.id, registered.data.id);
  assert.equal(login.data.user.passwordHash, undefined);
  return { ...registered.data, token: login.data.accessToken, registration: body };
}

async function open(user, balance = '0') {
  return (await http('/accounts', {
    method: 'POST', token: user.token, status: 201,
    body: { accountName: 'HTTP E2E', accountType: 'PAYMENT', initialDeposit: balance },
  })).data;
}

before(async () => {
  const connectionString = process.env.E2E_DATABASE_URL || process.env.DATABASE_URL;
  if (!connectionString || !decodeURIComponent(new URL(connectionString).pathname.slice(1)).endsWith('_test')) {
    throw new Error('Set E2E_DATABASE_URL to a dedicated PostgreSQL database ending in _test');
  }
  // Guard above runs BEFORE migrations or any database writes.
  // Check connectivity first so setup failures show the real PostgreSQL error.
  db = new Client({ connectionString, connectionTimeoutMillis: 5000 });
  await db.connect();
  dbConnected = true;
  try { execFileSync(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'deploy'], {
    cwd: root, env: { ...process.env, DATABASE_URL: connectionString }, timeout: 60000, stdio: 'pipe',
  }); } catch (error) {
    throw new Error(`E2E migration failed: ${error.stderr?.toString() || error.message}`);
  }
  dbUrl = connectionString;
  const main = await startApp({ connectionString, redisUrl });
  ({ server, base, origin } = main);
  mainLogs = main.logs;
  alice = await register('alice');
  bob = await register('bob');
}, { timeout: 100000 });

after(async () => {
  try {
    await Promise.all([server, ...extraServers].map(stopApp));
  } finally {
    if (dbConnected) {
      try {
        // Restrict cleanup to this run, including registrations from a failed assertion.
        await db.query('BEGIN');
        const ids = (await db.query('SELECT user_id FROM users WHERE email LIKE $1', [`${runId}-%`])).rows.map(r => r.user_id);
        const accounts = (await db.query('SELECT id FROM bank_accounts WHERE user_id = ANY($1::text[])', [ids])).rows.map(r => r.id);
        await db.query('DELETE FROM financial_transactions WHERE account_id = ANY($1::text[])', [accounts]);
        await db.query('DELETE FROM transfers WHERE initiated_by_user_id = ANY($1::text[])', [ids]);
        await db.query('DELETE FROM bank_accounts WHERE user_id = ANY($1::text[])', [ids]);
        await db.query('DELETE FROM users WHERE user_id = ANY($1::text[])', [ids]);
        await db.query('COMMIT');
      } catch (error) { await db.query('ROLLBACK'); throw error; }
      finally { await db.end(); }
    } else if (db) await db.end();
  }
});

test('full lifecycle over HTTP: money, history, close, and replay after close', async () => {
  const a = await open(alice, '100000');
  const b = await open(bob);
  assert.equal(a.currency, 'VND');
  const tx = (type, amount) => http(`/accounts/${a.id}/transactions`, {
    method: 'POST', token: alice.token, body: { type, amount }, status: 201,
  });
  assert.equal((await tx('CREDIT', '400000')).data.balanceAfter, '500000');
  assert.equal((await tx('DEBIT', '100000')).data.balanceAfter, '400000');
  const transfer = { sourceAccountId: a.id, destinationAccountNumber: b.accountNumber, amount: '250000' };
  const headers = { 'Idempotency-Key': randomUUID() };
  const original = await http('/transfers', { method: 'POST', token: alice.token, body: transfer, headers, status: 201 });
  assert.equal(original.data.requestHash, undefined);
  const replay = await http('/transfers', { method: 'POST', token: alice.token, body: transfer, headers });
  assert.deepEqual(replay.data, original.data);
  await http('/transfers', {
    method: 'POST',
    token: alice.token,
    body: { ...transfer, amount: '250001' },
    headers,
    status: 409,
    code: 'IDEMPOTENCY_KEY_CONFLICT',
  });
  assert.equal((await http(`/accounts/${a.id}`, { token: alice.token })).data.currentBalance, '150000');
  assert.equal((await http(`/accounts/${b.id}`, { token: bob.token })).data.currentBalance, '250000');
  const history = await http(`/accounts/${a.id}/transactions?limit=10`, { token: alice.token });
  assert.deepEqual(history.pagination, { limit: 10, nextCursor: null, hasMore: false });
  assert.equal(history.data.length, 4);
  assert.deepEqual(history.data.map(t => t.referenceType).sort(), ['OPENING_DEPOSIT', 'CASH_DEPOSIT', 'CASH_WITHDRAWAL', 'TRANSFER_OUT'].sort());
  const debits = await http(`/accounts/${a.id}/transactions?type=DEBIT`, { token: alice.token });
  assert.equal(debits.data.length, 2);
  assert.ok(debits.data.every(t => t.transactionType === 'DEBIT'));
  const incoming = await http(`/accounts/${b.id}/transactions`, { token: bob.token });
  assert.equal(incoming.data.length, 1);
  assert.equal(incoming.data[0].transferId, original.data.id);
  await http(`/accounts/${a.id}`, { method: 'DELETE', token: alice.token, status: 409, code: 'ACCOUNT_HAS_BALANCE' });
  await tx('DEBIT', '150000');
  await http(`/accounts/${a.id}`, { method: 'DELETE', token: alice.token, status: 204 });
  const closed = (await http(`/accounts/${a.id}`, { token: alice.token })).data;
  assert.equal(closed.status, 'CLOSED');
  assert.ok(closed.closedAt);
  assert.deepEqual((await http('/transfers', { method: 'POST', token: alice.token, body: transfer, headers })).data, original.data);
  assert.equal((await allHistory(a.id, alice.token)).items.length, 5);
  const list = await http('/accounts?page=1&limit=1', { token: alice.token });
  assert.equal(list.pagination.limit, 1);
  assert.ok(list.data.every(account => account.id !== b.id));
});

test('guard rejects missing, invalid and expired bearer tokens', async () => {
  for (const token of [undefined, 'invalid-token', jwt.sign({ sub: alice.id }, secret, { expiresIn: -1 })]) {
    await http('/accounts', { token, status: 401, code: 'UNAUTHORIZED' });
    await http('/accounts', { method: 'POST', token, body: {}, status: 401 });
  }
});

test('identity rejects duplicate email, wrong password and malformed DTOs', async () => {
  await http('/auth/register', { method: 'POST', body: alice.registration, status: 409, code: 'EMAIL_EXISTS' });
  await http('/auth/login', { method: 'POST', body: { email: alice.email, password: 'wrong' }, status: 401, code: 'INVALID_CREDENTIALS' });
  const invalid = await http('/auth/register', { method: 'POST', body: { ...alice.registration, email: 'invalid', extra: true }, status: 400, code: 'VALIDATION_ERROR' });
  assert.ok(invalid.error.details.some(d => d.field === 'email'));
  assert.ok(invalid.error.details.some(d => d.field === 'extra'));
});

test('DTO validation rejects invalid UUIDs, pagination, body types and extra fields', async () => {
  await http('/accounts/not-a-uuid', { token: alice.token, status: 400, code: 'VALIDATION_ERROR' });
  await http('/accounts?page=0', { token: alice.token, status: 400, code: 'VALIDATION_ERROR' });
  await http('/accounts', { method: 'POST', token: alice.token, status: 400, code: 'VALIDATION_ERROR',
    body: { accountName: 'Invalid', accountType: 'UNKNOWN', initialDeposit: 123, userId: bob.id } });
  const a = await open(alice);
  await http('/accounts/not-a-uuid/transactions', { token: alice.token, status: 400, code: 'VALIDATION_ERROR' });
  await http('/accounts/not-a-uuid/transactions', {
    method: 'POST',
    token: alice.token,
    body: { type: 'CREDIT', amount: '100' },
    status: 400,
    code: 'VALIDATION_ERROR',
  });
  await http(`/accounts/${a.id}/transactions`, {
    method: 'POST',
    token: alice.token,
    body: { type: 'CREDIT', amount: '100' },
    headers: { 'Idempotency-Key': 'short' },
    status: 400,
    code: 'VALIDATION_ERROR',
  });
  await http(`/accounts/${a.id}/transactions?from=invalid`, { token: alice.token, status: 400, code: 'VALIDATION_ERROR' });
  for (const amount of ['-1', '0', '1.5', 100]) {
    await http(`/accounts/${a.id}/transactions`, { method: 'POST', token: alice.token,
      body: { type: 'CREDIT', amount }, status: 400 });
  }
  assert.equal((await http(`/accounts/${a.id}`, { token: alice.token })).data.currentBalance, '0');
});

test('ownership protects reads, history, writes, close and transfers with 404', async () => {
  const a = await open(alice, '1000');
  const b = await open(bob);
  for (const [path, method, body] of [
    [`/accounts/${a.id}`, 'GET'], [`/accounts/${a.id}/transactions`, 'GET'],
    [`/accounts/${a.id}`, 'DELETE'], [`/accounts/${a.id}/transactions`, 'POST', { type: 'DEBIT', amount: '1' }],
    ['/transfers', 'POST', { sourceAccountId: a.id, destinationAccountNumber: b.accountNumber, amount: '1' }],
  ]) await http(path, { method, body, token: bob.token, headers: { 'Idempotency-Key': randomUUID() }, status: 404, code: 'ACCOUNT_NOT_FOUND' });
  assert.equal((await http(`/accounts/${a.id}`, { token: alice.token })).data.currentBalance, '1000');
});

test('transfer header validation, insufficient funds and closed destination do not move money', async () => {
  const a = await open(alice, '100');
  const b = await open(bob);
  const body = { sourceAccountId: a.id, destinationAccountNumber: b.accountNumber, amount: '101' };
  for (const key of [undefined, 'short', 'x'.repeat(129)]) {
    await http('/transfers', { method: 'POST', token: alice.token, body, headers: key ? { 'Idempotency-Key': key } : {}, status: 400, code: 'VALIDATION_ERROR' });
  }
  await http('/transfers', { method: 'POST', token: alice.token, body, headers: { 'Idempotency-Key': randomUUID() }, status: 409, code: 'INSUFFICIENT_FUNDS' });
  await http(`/accounts/${b.id}`, { method: 'DELETE', token: bob.token, status: 204 });
  await http('/transfers', { method: 'POST', token: alice.token, body: { ...body, amount: '1' }, headers: { 'Idempotency-Key': randomUUID() }, status: 409, code: 'ACCOUNT_NOT_ACTIVE' });
  assert.equal((await http(`/accounts/${a.id}`, { token: alice.token })).data.currentBalance, '100');
  assert.equal((await allHistory(a.id, alice.token)).items.length, 1);
});

// ---------------------------------------------------------------------------
// Phase 2 (An): cursor pagination, read cache, health, metrics
// ---------------------------------------------------------------------------

test('statement uses keyset cursor pagination: no duplicates, no gaps, newest first, stable under inserts', async () => {
  const a = await open(alice, '1000');
  for (let i = 1; i <= 24; i += 1) {
    await http(`/accounts/${a.id}/transactions`, { method: 'POST', token: alice.token,
      body: { type: i % 3 === 0 ? 'DEBIT' : 'CREDIT', amount: String(i) }, status: 201 });
  }
  const { pages, items } = await allHistory(a.id, alice.token, 'limit=10');
  assert.deepEqual(pages.map(page => page.data.length), [10, 10, 5]);
  assert.equal(new Set(items.map(t => t.id)).size, 25);
  assert.equal(items.at(-1).referenceType, 'OPENING_DEPOSIT');
  for (let i = 1; i < items.length; i += 1) {
    assert.ok(items[i - 1].createdAt >= items[i].createdAt, 'items must be newest first');
  }
  // Filters combine with the cursor.
  const debits = await allHistory(a.id, alice.token, 'limit=3&type=DEBIT');
  assert.equal(debits.items.length, 8);
  assert.ok(debits.items.every(t => t.transactionType === 'DEBIT'));

  // A new transaction while paging does not shift or duplicate the next pages.
  const first = await http(`/accounts/${a.id}/transactions?limit=10`, { token: alice.token });
  await http(`/accounts/${a.id}/transactions`, { method: 'POST', token: alice.token, body: { type: 'CREDIT', amount: '7' }, status: 201 });
  const second = await http(`/accounts/${a.id}/transactions?limit=10&cursor=${first.pagination.nextCursor}`, { token: alice.token });
  assert.deepEqual(second.data.map(t => t.id), items.slice(10, 20).map(t => t.id));
});

test('statement rejects old ?page=, bad cursors and from > to with 400', async () => {
  const a = await open(alice, '1');
  const q = (query) => http(`/accounts/${a.id}/transactions?${query}`, { token: alice.token, status: 400, code: 'VALIDATION_ERROR' });
  await q('page=1');
  await q('cursor=not%20base64');
  await q(`cursor=${Buffer.from('{"t":"x","i":"y"}').toString('base64url')}`);
  await q('limit=0');
  await q('limit=101');
  const badRange = await q('from=2026-02-01T00:00:00.000Z&to=2026-01-01T00:00:00.000Z');
  assert.deepEqual(badRange.error.details, [{ field: 'from', reason: 'from_must_not_be_after_to' }]);
  const sameInstant = await http(`/accounts/${a.id}/transactions?from=2026-01-01T00:00:00.000Z&to=2026-01-01T00:00:00.000Z`, { token: alice.token });
  assert.deepEqual(sameInstant.data, []);
});

test('reads see their own writes immediately (cache invalidated after commit)', async () => {
  const a = await open(alice, '1000');
  const b = await open(bob, '0');
  const balance = async (account, user) => (await http(`/accounts/${account.id}`, { token: user.token })).data.currentBalance;
  const listed = async (account, user) => (await http('/accounts?limit=100', { token: user.token })).data.find(x => x.id === account.id);

  // Warm detail + list entries for both owners.
  assert.equal(await balance(a, alice), '1000');
  assert.equal((await listed(a, alice)).currentBalance, '1000');
  assert.equal(await balance(b, bob), '0');
  assert.equal((await listed(b, bob)).currentBalance, '0');

  await http(`/accounts/${a.id}/transactions`, { method: 'POST', token: alice.token, body: { type: 'DEBIT', amount: '100' }, status: 201 });
  assert.equal(await balance(a, alice), '900');
  assert.equal((await listed(a, alice)).currentBalance, '900');

  await http(`/accounts/${a.id}/transactions`, { method: 'POST', token: alice.token, body: { type: 'CREDIT', amount: '50' }, status: 201 });
  assert.equal(await balance(a, alice), '950');

  // Transfer invalidates BOTH owners.
  await http('/transfers', { method: 'POST', token: alice.token, headers: { 'Idempotency-Key': randomUUID() },
    body: { sourceAccountId: a.id, destinationAccountNumber: b.accountNumber, amount: '200' }, status: 201 });
  assert.equal(await balance(a, alice), '750');
  assert.equal(await balance(b, bob), '200');
  assert.equal((await listed(b, bob)).currentBalance, '200');

  // Open / close also invalidate the owner's list.
  const c = await open(bob, '0');
  assert.equal((await listed(c, bob)).status, 'ACTIVE');
  await http(`/accounts/${c.id}`, { method: 'DELETE', token: bob.token, status: 204 });
  assert.equal((await listed(c, bob)).status, 'CLOSED');
  assert.equal((await http(`/accounts/${c.id}`, { token: bob.token })).data.status, 'CLOSED');

  // Cached entries are never served to another user.
  await http(`/accounts/${a.id}`, { token: bob.token, status: 404, code: 'ACCOUNT_NOT_FOUND' });
});

test('health endpoints live outside /api/v1, are public, and report dependencies', async () => {
  const live = await fetch(`${origin}/health/live`);
  assert.equal(live.status, 200);
  const liveBody = await live.json();
  assert.equal(liveBody.success, true);
  assert.equal(liveBody.data.status, 'ok');
  assert.equal(liveBody.meta.requestId, live.headers.get('x-request-id'));

  const ready = await (await fetch(`${origin}/health/ready`)).json();
  assert.equal(ready.data.checks.database.status, 'up');
  assert.equal(ready.data.checks.cache.status, redisUrl ? 'up' : 'disabled');
  assert.equal(ready.data.status, 'ok');

  assert.equal((await fetch(`${base}/health/live`)).status, 404);
});

test('GET /metrics exposes Prometheus text with route templates, cache and pool metrics', async () => {
  const a = await open(alice, '5');
  await http(`/accounts/${a.id}`, { token: alice.token });
  await http(`/accounts/${a.id}`, { token: alice.token });
  const response = await fetch(`${origin}/metrics`);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /text\/plain/);
  const text = await response.text();
  assert.match(text, /http_requests_total\{method="GET",route="\/api\/v1\/accounts\/:accountId",status_code="200"\} \d+/);
  assert.ok(!text.includes(a.id), 'raw ids must not become metric labels');
  assert.match(text, /db_pool_connections_max \d+/);
  assert.match(text, /process_cpu_user_seconds_total/);
  if (redisUrl) {
    assert.match(text, /cache_operations_total\{cache="accounts",operation="read",result="hit"\} [1-9]/);
    assert.match(text, /circuit_breaker_state\{breaker="redis"\} 0/);
  }
  assert.equal((await fetch(`${base}/metrics`)).status, 404);
});

test('Redis unreachable: API keeps serving from PostgreSQL and readiness reports degraded', async () => {
  const degraded = await startApp({
    connectionString: dbUrl,
    redisUrl: 'redis://127.0.0.1:1',
    extraEnv: { REDIS_COMMAND_TIMEOUT_MS: '50', CACHE_BREAKER_FAILURE_THRESHOLD: '2' },
  });
  extraServers.push(degraded.server);
  try {
    const ready = await (await fetch(`${degraded.origin}/health/ready`)).json();
    assert.equal(ready.data.status, 'degraded');
    assert.equal(ready.data.checks.cache.status, 'down');

    const call = async (path, options = {}) => {
      const response = await fetch(`${degraded.base}${path}`, {
        ...options, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${alice.token}`, ...(options.headers || {}) },
      });
      return { status: response.status, body: await response.json() };
    };
    const created = await call('/accounts', { method: 'POST', body: JSON.stringify({ accountName: 'No cache', accountType: 'PAYMENT', initialDeposit: '10' }) });
    assert.equal(created.status, 201);
    for (let i = 0; i < 4; i += 1) {
      const got = await call(`/accounts/${created.body.data.id}`);
      assert.equal(got.status, 200);
      assert.equal(got.body.data.currentBalance, '10');
    }
    const debit = await call(`/accounts/${created.body.data.id}/transactions`, { method: 'POST', body: JSON.stringify({ type: 'DEBIT', amount: '3' }) });
    assert.equal(debit.status, 201);
    assert.equal((await call(`/accounts/${created.body.data.id}`)).body.data.currentBalance, '7');

    const metrics = await (await fetch(`${degraded.origin}/metrics`)).text();
    assert.match(metrics, /circuit_breaker_state\{breaker="redis"\} [12]/);
  } finally {
    await stopApp(degraded.server);
  }
});

test('structured JSON access logs carry requestId and route template', async () => {
  const marker = await http('/accounts?limit=1', { token: alice.token });
  await new Promise(ok => setTimeout(ok, 100));
  const line = mainLogs().split('\n').find(l => l.includes(marker.meta.requestId));
  assert.ok(line, `no access log line for ${marker.meta.requestId}`);
  const entry = JSON.parse(line);
  assert.equal(entry.context, 'HTTP');
  assert.deepEqual(
    { event: entry.message.event, route: entry.message.route, statusCode: entry.message.statusCode, method: entry.message.method },
    { event: 'http_request', route: '/api/v1/accounts', statusCode: 200, method: 'GET' },
  );
  assert.equal(typeof entry.message.durationMs, 'number');
  assert.ok(!line.includes(alice.token), 'bearer token must never be logged');
});

test('optional Idempotency-Key on transactions supports replay and conflict detection', async () => {
  const a = await open(alice, '100000');
  const txKey = randomUUID();
  const idempotentTx = await http(`/accounts/${a.id}/transactions`, {
    method: 'POST',
    token: alice.token,
    body: { type: 'CREDIT', amount: '50000', description: 'Idempotent deposit' },
    headers: { 'Idempotency-Key': txKey },
    status: 201,
  });
  assert.equal(idempotentTx.data.requestHash, undefined);
  assert.equal(idempotentTx.data.balanceAfter, '150000');
  const idempotentTxReplay = await http(`/accounts/${a.id}/transactions`, {
    method: 'POST',
    token: alice.token,
    body: { type: 'CREDIT', amount: '50000', description: 'Idempotent deposit' },
    headers: { 'Idempotency-Key': txKey },
    status: 200,
  });
  assert.deepEqual(idempotentTxReplay.data, idempotentTx.data);
  await http(`/accounts/${a.id}/transactions`, {
    method: 'POST',
    token: alice.token,
    body: { type: 'CREDIT', amount: '50001', description: 'Idempotent deposit' },
    headers: { 'Idempotency-Key': txKey },
    status: 409,
    code: 'IDEMPOTENCY_KEY_CONFLICT',
  });
  assert.equal((await http(`/accounts/${a.id}`, { token: alice.token })).data.currentBalance, '150000');
  const txList = await http(`/accounts/${a.id}/transactions`, { token: alice.token });
  assert.equal(txList.data.length, 2);
  assert.equal(txList.pagination.hasMore, false);
});
