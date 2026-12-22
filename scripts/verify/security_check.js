const fs = require('node:fs/promises');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const baseUrl = process.env.SECURITY_CHECK_BASE_URL || 'http://localhost:5050';
const loginEmail = process.env.SECURITY_CHECK_EMAIL;
const loginPassword = process.env.SECURITY_CHECK_PASSWORD;
const failures = [];

function check(name, passed, details = '') {
  const label = passed ? 'PASS' : 'FAIL';
  console.log(`${label} ${name}${details ? `: ${details}` : ''}`);
  if (!passed) failures.push(name);
}

async function findImage(directory) {
  let entries;
  try {
    entries = await fs.readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }

  for (const entry of entries) {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      const nested = await findImage(fullPath);
      if (nested) return nested;
    } else if (/\.(png|jpe?g|gif|webp|avif)$/i.test(entry.name)) {
      return fullPath;
    }
  }
  return null;
}

async function main() {
  const envModule = path.resolve(__dirname, '../../src/config/env.js');
  const devEnv = { ...process.env, NODE_ENV: 'development', JWT_SECRET: '' };
  const devResult = spawnSync(process.execPath, ['-e', `require(${JSON.stringify(envModule)})`], {
    encoding: 'utf8',
    env: devEnv
  });
  check(
    'development env accepts missing JWT_SECRET and warns',
    devResult.status === 0 && devResult.stderr.includes('JWT_SECRET is not set')
  );

  const productionEnv = { ...process.env, NODE_ENV: 'production', JWT_SECRET: '' };
  const productionResult = spawnSync(process.execPath, ['-e', `require(${JSON.stringify(envModule)})`], {
    encoding: 'utf8',
    env: productionEnv
  });
  check(
    'production env rejects missing JWT_SECRET',
    productionResult.status !== 0 &&
      `${productionResult.stdout}${productionResult.stderr}`.includes(
        'JWT_SECRET must be set (min 32 chars) in production'
      )
  );

  const shortSecretResult = spawnSync(process.execPath, ['-e', `require(${JSON.stringify(envModule)})`], {
    encoding: 'utf8',
    env: { ...process.env, NODE_ENV: 'production', JWT_SECRET: 'x'.repeat(31) }
  });
  check(
    'production env rejects short JWT_SECRET',
    shortSecretResult.status !== 0 &&
      `${shortSecretResult.stdout}${shortSecretResult.stderr}`.includes(
        'JWT_SECRET must be set (min 32 chars) in production'
      )
  );

  const health = await fetch(`${baseUrl}/`);
  check('backend is reachable', health.status === 200, `HTTP ${health.status}`);
  check('Helmet security headers enabled', health.headers.get('x-content-type-options') === 'nosniff');
  check(
    'Helmet permits cross-origin uploads',
    health.headers.get('cross-origin-resource-policy') === 'cross-origin'
  );

  const demoResponse = await fetch(`${baseUrl}/api/v1/auth/ensure-demo`, { method: 'POST' });
  check('demo seeding endpoint disabled returns 404', demoResponse.status === 404, `HTTP ${demoResponse.status}`);

  const evilResponse = await fetch(`${baseUrl}/`, { headers: { Origin: 'https://evil.example' } });
  check(
    'unlisted origin is blocked',
    evilResponse.status >= 400 && !evilResponse.headers.has('access-control-allow-origin'),
    `HTTP ${evilResponse.status}`
  );
  const localResponse = await fetch(`${baseUrl}/`, { headers: { Origin: 'http://localhost:5173' } });
  check(
    'localhost frontend origin is allowed',
    localResponse.headers.get('access-control-allow-origin') === 'http://localhost:5173'
  );

  if (loginEmail && loginPassword) {
    const login = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Forwarded-For': '198.51.100.10'
      },
      body: JSON.stringify({ email: loginEmail, password: loginPassword })
    });
    const loginBody = await login.json();
    const token = loginBody.data?.accessToken || loginBody.accessToken;
    check('valid login returns an access token', login.status === 200 && Boolean(token), `HTTP ${login.status}`);

    if (token) {
      const me = await fetch(`${baseUrl}/api/v1/auth/me`, {
        headers: {
          Authorization: `Bearer ${token}`,
          'X-Forwarded-For': '198.51.100.10'
        }
      });
      check('authenticated /me request succeeds', me.status === 200, `HTTP ${me.status}`);
    } else {
      check('authenticated /me request succeeds', false, 'skipped because login returned no token');
    }
  } else {
    console.log('SKIP valid login and /me checks: set SECURITY_CHECK_EMAIL and SECURITY_CHECK_PASSWORD.');
  }

  const wrongEmail = loginEmail || 'security-check-nonexistent@example.invalid';
  const wrongPassword = loginPassword ? `${loginPassword}-wrong` : 'invalid-security-check-password';
  let eleventhStatus = 0;
  let eleventhPayload = null;
  for (let attempt = 1; attempt <= 11; attempt++) {
    const response = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Forwarded-For': '198.51.100.11'
      },
      body: JSON.stringify({ email: wrongEmail, password: wrongPassword })
    });
    if (attempt === 11) {
      eleventhStatus = response.status;
      eleventhPayload = await response.json();
    }
  }
  check(
    '11th wrong-password login returns 429 JSON',
    eleventhStatus === 429 &&
      eleventhPayload?.success === false &&
      eleventhPayload?.message === 'Too many attempts. Please try again in 15 minutes.',
    `HTTP ${eleventhStatus}`
  );

  const uploadRoot = path.resolve(__dirname, '../../public/uploads');
  const imagePath = await findImage(uploadRoot);
  if (!imagePath) {
    console.log('SKIP upload image check: no image found under public/uploads.');
  } else {
    const relativePath = path.relative(uploadRoot, imagePath)
      .split(path.sep)
      .map(encodeURIComponent)
      .join('/');
    const imageResponse = await fetch(`${baseUrl}/uploads/${relativePath}`, {
      headers: { Origin: 'http://localhost:5173' }
    });
    const imageOrigin = imageResponse.headers.get('access-control-allow-origin');
    check(
      'image under /uploads loads cross-origin',
      imageResponse.status === 200 &&
        imageResponse.headers.get('content-type')?.startsWith('image/') &&
        imageResponse.headers.get('cross-origin-resource-policy') === 'cross-origin' &&
        (imageOrigin === '*' || imageOrigin === 'http://localhost:5173'),
      `HTTP ${imageResponse.status}`
    );
  }

  if (failures.length) {
    console.error(`Failed checks: ${failures.join(', ')}`);
    process.exitCode = 1;
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
