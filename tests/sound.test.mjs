// Audio context lifecycle with a stand-in context: the sound must come back
// after the browser suspended it or iOS interrupted it (call, Siri).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Sound } from '../src/audio.js';

function fakeContext(state, resume = async (ctx) => { ctx.state = 'running'; }) {
  const ctx = { state, resumed: 0 };
  ctx.resume = () => { ctx.resumed++; return resume(ctx); };
  ctx.suspend = async () => { ctx.state = 'suspended'; };
  return ctx;
}

test('resume() restarts a suspended or interrupted context', () => {
  for (const state of ['suspended', 'interrupted']) {
    const s = new Sound();
    s.ctx = fakeContext(state);
    s.resume();
    assert.equal(s.ctx.resumed, 1, state);
  }
});

test('resume() leaves a running or closed context alone', () => {
  for (const state of ['running', 'closed']) {
    const s = new Sound();
    s.ctx = fakeContext(state);
    s.resume();
    assert.equal(s.ctx.resumed, 0, state);
  }
});

test('a refused resume (interruption still on) does not throw and can be retried', async () => {
  const s = new Sound();
  s.ctx = fakeContext('interrupted', async () => { throw new Error('InvalidStateError'); });
  s.resume();
  await new Promise((r) => setImmediate(r));
  s.ctx.resume = () => { throw new Error('sync failure'); };
  assert.doesNotThrow(() => s.resume());
});

test('start() on an existing interrupted context resumes it', async () => {
  const s = new Sound();
  s.ctx = fakeContext('interrupted');
  await s.start();
  assert.equal(s.ctx.state, 'running');
});
