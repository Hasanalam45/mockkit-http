// Standalone JavaScript client (native fetch, Node.js 18+ stdlib)
const baseUrl = (process.argv[2] || 'http://localhost:4000').replace(/\/+$/, '');

let allPass = true;

function pass(step) {
  console.log(`${step}: PASS`);
}

function fail(step, err) {
  console.error(`${step}: FAIL (${err})`);
  allPass = false;
}

async function run() {
  let createdId = null;

  // 1. GET list
  try {
    const res = await fetch(`${baseUrl}/users`);
    if (res.status !== 200) throw new Error(`Expected 200, got ${res.status}`);
    const ct = res.headers.get('content-type') || '';
    if (!ct.includes('application/json')) throw new Error(`Expected application/json, got ${ct}`);
    const cors = res.headers.get('access-control-allow-origin');
    if (!cors) throw new Error('Missing CORS header');
    const data = await res.json();
    if (!Array.isArray(data)) throw new Error('Expected JSON array');
    pass('GET list');
  } catch (err) {
    fail('GET list', err.message);
  }

  // 2. GET one
  try {
    const res = await fetch(`${baseUrl}/users/1`);
    if (res.status !== 200) throw new Error(`Expected 200, got ${res.status}`);
    const data = await res.json();
    if (!data || data.id !== 1) throw new Error(`Expected record with id 1, got ${JSON.stringify(data)}`);
    pass('GET one');
  } catch (err) {
    fail('GET one', err.message);
  }

  // 3. POST new
  try {
    const newRecord = {
      name: 'Grace Hopper',
      email: 'grace@example.com',
      active: true,
      joinedAt: new Date().toISOString(),
      profile: {
        bio: 'Computer scientist and naval officer',
        website: 'https://example.com/grace',
      },
      skills: ['COBOL', 'Compilers'],
    };
    const res = await fetch(`${baseUrl}/users`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(newRecord),
    });
    if (res.status !== 201) throw new Error(`Expected 201, got ${res.status}`);
    const data = await res.json();
    if (!data || typeof data.id !== 'number') throw new Error(`Expected numeric id in response, got ${JSON.stringify(data)}`);
    createdId = data.id;
    pass('POST');
  } catch (err) {
    fail('POST', err.message);
  }

  // 4. PATCH
  if (createdId !== null) {
    try {
      const res = await fetch(`${baseUrl}/users/${createdId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Admiral Grace Hopper', active: false }),
      });
      if (res.status !== 200) throw new Error(`Expected 200, got ${res.status}`);
      const data = await res.json();
      if (data.name !== 'Admiral Grace Hopper' || data.active !== false) {
        throw new Error(`Fields not updated correctly: ${JSON.stringify(data)}`);
      }
      pass('PATCH');
    } catch (err) {
      fail('PATCH', err.message);
    }
  } else {
    fail('PATCH', 'Skipped due to failed POST');
  }

  // 5. DELETE
  if (createdId !== null) {
    try {
      const res = await fetch(`${baseUrl}/users/${createdId}`, { method: 'DELETE' });
      if (res.status !== 204) throw new Error(`Expected 204, got ${res.status}`);
      const verify = await fetch(`${baseUrl}/users/${createdId}`);
      if (verify.status !== 404) throw new Error(`Expected 404 after delete, got ${verify.status}`);
      pass('DELETE');
    } catch (err) {
      fail('DELETE', err.message);
    }
  } else {
    fail('DELETE', 'Skipped due to failed POST');
  }

  console.log(`all pass: ${allPass ? 'PASS' : 'FAIL'}`);
  process.exit(allPass ? 0 : 1);
}

run();
