import assert from 'node:assert/strict';
import test from 'node:test';
import { createGopsHubAlerts } from '../dist/services/gopsHubAlerts.js';

const now = Date.parse('2026-12-19T12:00:00Z');
const secret = 'shared-example-secret-that-is-not-used-in-production';
const ownerPsid = '12345';
const alert = {
  eventId: '1d4db15d-38d4-42d0-b9c8-fceb3bc39d16',
  type: 'warning',
  url: 'https://gopshub.example/dashboard'
};

function fixture({ lastInteraction = null, configuredSecret = secret } = {}) {
  const claimed = new Set();
  const sent = [];
  const state = new Map();
  if (lastInteraction !== null) state.set(ownerPsid, new Date(lastInteraction));
  const handlers = createGopsHubAlerts({
    sharedSecret: configuredSecret,
    ownerPsid,
    pageId: '67890'
  }, {
    latestGopsInteraction: async (id) => state.get(id) ?? null,
    recordGopsInteraction: async (id, at) => state.set(id, at),
    claimGopsAlert: async (id) => {
      if (claimed.has(id)) return false;
      claimed.add(id);
      return true;
    }
  }, async (psid, text) => sent.push({ psid, text }), () => now);

  async function post(body = alert, authorization = 'Bearer ' + secret) {
    let status = 200;
    let data;
    await handlers.receiveAlert({ body, get: () => authorization }, {
      status(code) {
        status = code;
        return this;
      },
      json(payload) {
        data = payload;
      }
    });
    return { status, data };
  }
  return { ...handlers, sent, state, post };
}

test('requires the service credential and delivers each eligible event once to the owner', async () => {
  const { sent, post } = fixture({ lastInteraction: now - 1000 });
  assert.equal((await post(alert, 'Bearer rejected')).status, 401);
  assert.equal((await post({ ...alert, recipient: '999' })).status, 400);
  assert.equal((await post()).data.status, 'sent');
  assert.equal((await post()).data.status, 'duplicate');
  assert.deepEqual(sent, [{
    psid: ownerPsid,
    text: 'GOpsHub · Cảnh báo\nhttps://gopshub.example/dashboard'
  }]);
});

test('disabled and expired windows never call the Send API', async () => {
  const disabled = fixture({ configuredSecret: '' });
  assert.equal((await disabled.post()).status, 404);
  const expired = fixture({ lastInteraction: now - 24 * 60 * 60 * 1000 });
  assert.equal((await expired.post()).data.status, 'outside_window');
  assert.deepEqual(disabled.sent, []);
  assert.deepEqual(expired.sent, []);
});

test('only an inbound message from the configured owner and Page opens a window', async () => {
  const { recordInteraction, sent, post } = fixture();
  const payload = (senderId, isEcho) => ({ entry: [{
    id: '67890',
    messaging: [{
      sender: { id: senderId },
      recipient: { id: '67890' },
      timestamp: now - 1000,
      message: { mid: 'message', is_echo: isEcho }
    }]
  }] });
  await recordInteraction(payload('999', false));
  await recordInteraction(payload(ownerPsid, true));
  assert.equal((await post()).data.status, 'outside_window');
  await recordInteraction(payload(ownerPsid, false));
  assert.equal((await post()).data.status, 'sent');
  assert.equal(sent.length, 1);
});

test('sends the report title and details to the owner with the dashboard link', async () => {
  const { sent, post } = fixture({ lastInteraction: now - 1000 });
  const result = await post({
    ...alert,
    title: '📊 Báo cáo ngày 03/02/2030',
    message: '📬 Email: đã dọn 7 thư\n💳 Tài chính: chi 123,456 ₫'
  });

  assert.equal(result.data.status, 'sent');
  assert.deepEqual(sent, [{
    psid: ownerPsid,
    text: 'GOpsHub · 📊 Báo cáo ngày 03/02/2030\n\n📬 Email: đã dọn 7 thư\n💳 Tài chính: chi 123,456 ₫\n\nhttps://gopshub.example/dashboard'
  }]);
});

test('shortens a long alert without breaking Unicode or dropping the dashboard link', async () => {
  const { sent, post } = fixture({ lastInteraction: now - 1000 });
  const result = await post({
    ...alert,
    title: 'Báo cáo dài',
    message: 'Chi tiết: ' + '📬'.repeat(2500)
  });

  assert.equal(result.data.status, 'sent');
  const text = sent[0].text;
  assert.ok(text.length <= 2000);
  assert.equal(text, text.toWellFormed());
  assert.ok(text.startsWith('GOpsHub · Báo cáo dài\n\nChi tiết: '));
  assert.ok(text.endsWith('…\n\nhttps://gopshub.example/dashboard'));
});
