// Run the actual handler with no network access or production credentials.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { transformSync } from 'esbuild';

const source = readFileSync(new URL('../src/pages/api/request.ts', import.meta.url), 'utf8');
const { code } = transformSync(source, { loader: 'ts', format: 'cjs', target: 'es2022' });
const member = { type: 'membership', email: 'driver@example.test' };
const agent = 'https://api.agentmail.to/v0/inboxes/test/drafts';

function fixture() {
  const vars = {
    AGENTMAIL_API_KEY: 'fixture', AGENTMAIL_INBOX_ID: 'test', REQUESTS_NOTIFY_EMAIL: 'owner@example.test',
    REQUESTS_WEBHOOK_URL: 'https://example.test/webhook', UNSUBSCRIBE_SECRET: 'test-unsubscribe',
  };
  const calls = [], drafts = [];
  const mod = { exports: {} };
  runInNewContext(code, {
    module: mod, exports: mod.exports, Response, TextEncoder, crypto,
    require(name) {
      assert.equal(name, 'astro:env/server');
      return { getSecret: key => vars[key] };
    },
    async fetch(url, init) {
      calls.push(url);
      drafts.push(JSON.parse(init.body));
      return new Response('{}', { status: 200 });
    },
  });
  function post(fields, headers = {}) {
    const body = new FormData();
    for (const [name, value] of Object.entries(fields)) {
      for (const item of [value].flat()) body.append(name, item);
    }
    return mod.exports.POST({ request: new Request('https://ocp3d.com/api/request', {
      method: 'POST', body, headers: { accept: 'application/json', ...headers },
    }) });
  }
  return { api: mod.exports, post, calls, drafts };
}

test('old membership posts never send an alert, welcome or webhook', async () => {
  const f = fixture();
  for (const data of [member, { ...member, company: 'bot' },
    { ...member, type: ['request', 'membership'], name: 'Driver', vehicle: 'Car', part: 'trim' }]) {
    const response = await f.post(data);
    assert.equal(response.status, 410);
    assert.deepEqual(await response.json(), { ok: false, error: 'email_only' });
  }
  assert.deepEqual(f.calls, []);
});

test('native signup without JS offers a manual request, not an automatic subscription', async () => {
  const f = fixture();
  const res = await f.post({ type: 'membership', email: member.email }, { accept: 'text/html' });
  assert.equal(res.status, 303);
  assert.equal(res.headers.get('location'), '/#register');
  assert.deepEqual(f.calls, []);
});

test('part enquiries and opt-outs still work independently with signups disabled', async () => {
  const f = fixture();
  const enquiry = { name: 'Driver', email: member.email, vehicle: 'Example car', part: 'trim' };
  const response = await f.post(enquiry);
  assert.equal(response.status, 200);
  const id = (await response.json()).case;
  assert.match(id, /^LCS-[A-Z0-9]{5}$/);
  assert.equal(f.drafts[0].client_id, id);
  assert.equal(f.drafts[1].client_id, id + '-ack');
  const link = new URL(await f.api.unsubLink(member.email));
  assert.equal(await f.api.unsubTokenValid(member.email, link.searchParams.get('t')), true);
  assert.equal(await f.api.optOut(member.email), true);
  assert.deepEqual(f.calls, [agent, agent, agent]);
  assert.deepEqual(f.drafts.map(d => d.to), ['owner@example.test', member.email, 'owner@example.test']);
  assert.match(f.drafts[2].subject, /unsubscribe/);
});
