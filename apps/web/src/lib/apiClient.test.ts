import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveApiUrl } from './apiClient';

test('resolveApiUrl returns relative path when VITE_API_BASE_URL is empty', () => {
  assert.equal(resolveApiUrl('/api/bootstrap', ''), '/api/bootstrap');
  assert.equal(resolveApiUrl('/api/orders/checkout', undefined), '/api/orders/checkout');
  assert.equal(resolveApiUrl('api/health', '   '), '/api/health');
});

test('resolveApiUrl strips trailing slashes from base URL and preserves query strings', () => {
  assert.equal(
    resolveApiUrl('/api/bootstrap?email=test%40example.com', 'https://api.niagaomni.vercel.app/'),
    'https://api.niagaomni.vercel.app/api/bootstrap?email=test%40example.com'
  );
  assert.equal(
    resolveApiUrl('/api/staff/login', 'https://api.niagaomni.vercel.app///'),
    'https://api.niagaomni.vercel.app/api/staff/login'
  );
  assert.equal(
    resolveApiUrl('api/products', 'https://backend.example.com'),
    'https://backend.example.com/api/products'
  );
});
