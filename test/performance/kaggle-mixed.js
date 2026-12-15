import http from 'k6/http';
import { sleep } from 'k6';
import { Counter, Rate, Trend } from 'k6/metrics';

// Mixed workload (Phase 2): login + read + hot-account withdraw run IN PARALLEL on the same API,
// so the numbers show how one flow (e.g. CPU-heavy bcrypt login) hurts the others.
// Fixtures are prepared outside k6: setup traffic is excluded from these metrics.
const fixture = JSON.parse(open(__ENV.FIXTURE));
const protocol = JSON.parse(open(__ENV.PROTOCOL_FILE));
const mixed = protocol.mixed;
const base = __ENV.API_BASE || 'http://127.0.0.1:3000/api/v1';
const authBase = __ENV.AUTH_BASE || base;
const debitStatus = Number(__ENV.DEBIT_EXPECTED_STATUS || 201);
const duration = __ENV.DURATION || protocol.duration;

const latency = new Trend('operation_duration', true);
const errors = new Rate('operation_errors');
const requests = new Counter('operation_requests');
const successes = new Counter('operation_successes');

const SCENARIOS = ['login', 'read', 'withdraw'];
const thresholds = { operation_errors: [protocol.error_threshold] };
// Thresholds on tagged sub-metrics make k6 report each scenario separately in the summary.
for (const name of SCENARIOS) {
  thresholds[`operation_duration{scenario:${name}}`] = ['p(99)>=0'];
  thresholds[`operation_errors{scenario:${name}}`] = ['rate>=0'];
  thresholds[`operation_requests{scenario:${name}}`] = ['count>=0'];
  thresholds[`operation_successes{scenario:${name}}`] = ['count>=0'];
}

function scenario(exec, vus) {
  return { executor: 'constant-vus', exec, vus, duration, gracefulStop: protocol.graceful_stop };
}

export const options = {
  scenarios: {
    login: scenario('login', mixed.login_vus),
    read: scenario('read', mixed.read_vus),
    withdraw: scenario('withdraw', mixed.withdraw_vus),
  },
  summaryTrendStats: ['avg', 'min', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
  thresholds,
};

function uuid() {
  const hex = () => Math.floor(Math.random() * 16).toString(16);
  const part = (n) => Array.from({ length: n }, hex).join('');
  return `${part(8)}-${part(4)}-4${part(3)}-${'89ab'[Math.floor(Math.random() * 4)]}${part(3)}-${part(12)}`;
}

function params(token, name, extraHeaders = {}) {
  const headers = { 'Content-Type': 'application/json', ...extraHeaders };
  if (token) headers.Authorization = `Bearer ${token}`;
  return { timeout: protocol.request_timeout, headers, tags: { name } };
}

function body(response) {
  try { return response.json(); } catch (_) { return null; }
}

function record(response, ok) {
  latency.add(response.timings.duration);
  errors.add(!ok);
  requests.add(1);
  successes.add(ok ? 1 : 0);
  sleep(protocol.think_time_seconds); // Fixed think time; VUs are not requests/second.
}

export function login() {
  const response = http.post(`${authBase}/auth/login`, JSON.stringify({
    email: fixture.login.email, password: fixture.login.password,
  }), params(null, 'login'));
  const data = body(response);
  record(response, response.status === 200 && data?.success === true && typeof data?.data?.accessToken === 'string');
}

export function read() {
  const response = http.get(`${base}/accounts?page=1&limit=${protocol.fixture.list_limit}`, params(fixture.reader.token, 'read'));
  const data = body(response);
  const ids = Array.isArray(data?.data) ? data.data.map((account) => account?.id) : null;
  const expected = fixture.reader.accountIds;
  record(response, response.status === 200 && data?.success === true && Array.isArray(ids) &&
    ids.length === expected.length && ids.every((id) => expected.includes(id)));
}

export function withdraw() {
  // A unique Idempotency-Key per request: ignored by the Phase 1 API, required semantics in Phase 2.
  const response = http.post(`${base}/accounts/${fixture.writer.hotAccountId}/transactions`,
    JSON.stringify({ type: 'DEBIT', amount: protocol.fixture.debit_amount }),
    params(fixture.writer.token, 'withdraw', { 'Idempotency-Key': uuid() }));
  const data = body(response);
  record(response, response.status === debitStatus && data?.success === true &&
    data?.data?.amount === protocol.fixture.debit_amount && data?.data?.accountId === fixture.writer.hotAccountId);
}

export function handleSummary(data) {
  const perScenario = {};
  for (const name of SCENARIOS) {
    perScenario[name] = {
      latency: data.metrics[`operation_duration{scenario:${name}}`]?.values,
      errors: data.metrics[`operation_errors{scenario:${name}}`]?.values,
      requests: data.metrics[`operation_requests{scenario:${name}}`]?.values,
      successes: data.metrics[`operation_successes{scenario:${name}}`]?.values,
    };
  }
  return {
    [__ENV.SUMMARY]: JSON.stringify(data, null, 2),
    stdout: JSON.stringify({ workload: 'mixed', perScenario }, null, 2) + '\n',
  };
}
