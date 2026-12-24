import assert from 'node:assert/strict';
import test from 'node:test';

const webUrl = process.env.WEB_URL;
const apiUrl = process.env.API_URL;

test('deployed web app responds successfully', { skip: !webUrl && 'Set WEB_URL to the deployed web origin' }, async () => {
  const response = await fetch(webUrl);

  assert.equal(response.status, 200);
});

test('deployed API health endpoint reports the API service', { skip: !apiUrl && 'Set API_URL to the deployed API origin' }, async () => {
  const response = await fetch(`${apiUrl}/health`);
  const payload = await response.json();

  assert.equal(response.status, 200);
  assert.deepEqual(payload, { ok: true, service: '@music/api' });
});