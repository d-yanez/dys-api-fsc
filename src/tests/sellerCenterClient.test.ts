import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import https from 'node:https';
import { httpGet, httpPost } from '../infrastructure/sellercenter/sellerCenterClient';
import { env } from '../infrastructure/config/env';

type TimeoutEnv = { scHttpTimeoutMs?: number };

const originalRequest = https.request;
const originalGet = https.get;
const originalTimeoutMs = (env as unknown as TimeoutEnv).scHttpTimeoutMs;

test.afterEach(() => {
  https.request = originalRequest;
  https.get = originalGet;
  (env as unknown as TimeoutEnv).scHttpTimeoutMs = originalTimeoutMs;
});

test('httpGet aborts a hung diagnostic lookup after the absolute timeout', async () => {
  class HungRequest extends EventEmitter {
    destroy(error: Error) {
      this.emit('error', error);
      this.emit('close');
      return this;
    }
  }

  const request = new HungRequest();
  https.get = (() => request) as unknown as typeof https.get;

  const startedAt = Date.now();
  await assert.rejects(
    () => httpGet('https://sellercenter.test/?Action=GetOrderItems', { timeoutMs: 20 }),
    (error: unknown) => error instanceof Error && error.name === 'SellerCenterRequestTimeoutError'
  );
  assert.ok(Date.now() - startedAt < 500);
});

test('httpGet applies the configured default timeout when no timeout option is passed', { timeout: 1000 }, async () => {
  class HungRequest extends EventEmitter {
    destroy(error: Error) {
      this.emit('error', error);
      this.emit('close');
      return this;
    }
  }

  const request = new HungRequest();
  https.get = (() => request) as unknown as typeof https.get;
  (env as unknown as TimeoutEnv).scHttpTimeoutMs = 20;

  const startedAt = Date.now();
  await assert.rejects(
    () => httpGet('https://sellercenter.test/?Action=GetStock'),
    (error: unknown) => error instanceof Error && error.name === 'SellerCenterRequestTimeoutError'
  );
  assert.ok(Date.now() - startedAt < 500);
});

test('httpPost applies the configured default timeout when no timeout option is passed', { timeout: 1000 }, async () => {
  class HungRequest extends EventEmitter {
    write() {}
    end() {}
    destroy(error: Error) {
      this.emit('error', error);
      this.emit('close');
      return this;
    }
  }

  const request = new HungRequest();
  https.request = (() => request) as unknown as typeof https.request;
  (env as unknown as TimeoutEnv).scHttpTimeoutMs = 20;

  const startedAt = Date.now();
  await assert.rejects(
    () => httpPost('https://sellercenter.test/upload', '{}'),
    (error: unknown) => error instanceof Error && error.name === 'SellerCenterRequestTimeoutError'
  );
  assert.ok(Date.now() - startedAt < 500);
});

test('Seller Center HTTP timeout is configured with a positive default', () => {
  assert.ok(Number.isInteger(originalTimeoutMs));
  assert.ok(originalTimeoutMs !== undefined && originalTimeoutMs > 0);
});

test('httpPost aborts a hung upstream after the absolute timeout', async () => {
  class HungRequest extends EventEmitter {
    write() {}
    end() {}
    destroy(error: Error) {
      this.emit('error', error);
      this.emit('close');
      return this;
    }
  }

  const request = new HungRequest();
  https.request = (() => request) as unknown as typeof https.request;

  const startedAt = Date.now();
  await assert.rejects(
    () => httpPost('https://sellercenter.test/upload', '{}', undefined, { timeoutMs: 20 }),
    (error: unknown) => error instanceof Error && error.name === 'SellerCenterRequestTimeoutError'
  );
  assert.ok(Date.now() - startedAt < 500);
});
