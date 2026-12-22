const fs = require('node:fs/promises');
const path = require('node:path');

const API_BASE = process.env.QA_API_BASE || 'http://localhost:5050/api/v1';
const STATE_PATH = path.join(__dirname, 'qa-state.json');

async function request(method, route, { token, body, origin, ip } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (origin) headers.Origin = origin;
  if (ip) headers['X-Forwarded-For'] = ip;

  const response = await fetch(`${API_BASE}${route}`, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {})
  });
  const text = await response.text();
  let payload = text;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {}

  return {
    status: response.status,
    headers: response.headers,
    body: payload,
    text
  };
}

function dataOf(response) {
  return response?.body?.data ?? null;
}

function listOf(response) {
  const data = dataOf(response);
  if (Array.isArray(data)) return data;
  if (Array.isArray(data?.items)) return data.items;
  if (Array.isArray(data?.rows)) return data.rows;
  if (Array.isArray(data?.invoices)) return data.invoices;
  if (Array.isArray(data?.loads)) return data.loads;
  if (Array.isArray(data?.jobs)) return data.jobs;
  if (Array.isArray(data?.drivers)) return data.drivers;
  if (Array.isArray(data?.customers)) return data.customers;
  if (Array.isArray(data?.vehicles)) return data.vehicles;
  if (Array.isArray(data?.history)) return data.history;
  if (Array.isArray(data?.payRecords)) return data.payRecords;
  return [];
}

function messageOf(response) {
  return response?.body?.message ||
    response?.body?.error?.message ||
    response?.body?.data?.message ||
    response?.text?.slice(0, 180) ||
    'no response message';
}

function check(name, passed, status, reason = '') {
  const outcome = passed ? 'PASS' : 'FAIL';
  console.log(`[${outcome}] ${name} — HTTP ${status}${reason ? ` — ${reason}` : ''}`);
  return Boolean(passed);
}

function expectStatus(name, response, expected, reason = '') {
  const statuses = Array.isArray(expected) ? expected : [expected];
  return check(
    name,
    statuses.includes(response?.status),
    response?.status ?? 0,
    reason || messageOf(response)
  );
}

function record(state, group, kind, name, value) {
  const id = value?.id || value?.[`${kind}Id`] || null;
  const entry = { group, kind, name, id };
  state.records.push(entry);
  console.log(`[RECORD] ${JSON.stringify(entry)}`);
  return entry;
}

async function saveState(state) {
  await fs.writeFile(STATE_PATH, JSON.stringify(state, null, 2), 'utf8');
}

async function readState() {
  return JSON.parse(await fs.readFile(STATE_PATH, 'utf8'));
}

async function login(email, password, ip) {
  const response = await request('POST', '/auth/login', {
    body: { email, password },
    ip
  });
  return {
    response,
    token: dataOf(response)?.accessToken || null,
    user: dataOf(response)?.user || null
  };
}

module.exports = {
  API_BASE,
  STATE_PATH,
  check,
  dataOf,
  expectStatus,
  listOf,
  login,
  messageOf,
  readState,
  record,
  request,
  saveState
};
