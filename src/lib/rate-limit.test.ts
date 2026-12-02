import { describe, expect, it } from 'vitest';
import { clientKey, createRateLimiter, isLocalPeer } from './rate-limit.js';

describe('createRateLimiter', () => {
  it('allows up to max within a window, then blocks', () => {
    let t = 0;
    const limiter = createRateLimiter({ name: 't', windowMs: 1000, max: 3, now: () => t });
    expect(limiter.consume('a')).toBe(true);
    expect(limiter.consume('a')).toBe(true);
    expect(limiter.consume('a')).toBe(true);
    expect(limiter.consume('a')).toBe(false);
  });

  it('resets after the window elapses', () => {
    let t = 0;
    const limiter = createRateLimiter({ name: 't', windowMs: 1000, max: 1, now: () => t });
    expect(limiter.consume('a')).toBe(true);
    expect(limiter.consume('a')).toBe(false);
    t = 1000;
    expect(limiter.consume('a')).toBe(true);
  });

  it('tracks keys independently', () => {
    const limiter = createRateLimiter({ name: 't', windowMs: 1000, max: 1, now: () => 0 });
    expect(limiter.consume('a')).toBe(true);
    expect(limiter.consume('b')).toBe(true);
    expect(limiter.consume('a')).toBe(false);
  });
});

describe('clientKey', () => {
  it('prefers cf-connecting-ip, then the forwarded client, then local', () => {
    expect(clientKey(new Headers({ 'cf-connecting-ip': '1.2.3.4', 'x-forwarded-for': '9.9.9.9' }))).toBe('1.2.3.4');
    expect(clientKey(new Headers({ 'x-forwarded-for': '5.6.7.8, 10.0.0.1' }))).toBe('5.6.7.8');
    expect(clientKey(new Headers())).toBe('local');
  });

  it('reads x-forwarded-for from the right: an address the client put in front does not count', () => {
    // A proxy appends the peer it saw; "203.0.113.9" is what the client claimed.
    expect(clientKey(new Headers({ 'x-forwarded-for': '203.0.113.9, 198.51.100.7' }))).toBe('198.51.100.7');
    expect(clientKey(new Headers({ 'x-forwarded-for': '203.0.113.9, 198.51.100.7, 10.0.0.2, 172.18.0.1' }))).toBe('198.51.100.7');
    // Only private hops (a LAN client behind our own proxy): the nearest one.
    expect(clientKey(new Headers({ 'x-forwarded-for': '192.168.1.20, 10.0.0.2' }))).toBe('10.0.0.2');
  });

  it('ignores forwarding headers from a client that connects directly from a public address', () => {
    const spoofed = new Headers({ 'cf-connecting-ip': '1.2.3.4', 'x-forwarded-for': '5.6.7.8' });
    expect(clientKey(spoofed, '198.51.100.7')).toBe('198.51.100.7');
    // The same headers from a local proxy or the Docker bridge are believed.
    expect(clientKey(spoofed, '127.0.0.1')).toBe('1.2.3.4');
    expect(clientKey(spoofed, '::ffff:172.18.0.1')).toBe('1.2.3.4');
    expect(clientKey(new Headers(), '192.168.1.5')).toBe('192.168.1.5');
  });

  it('knows local peers', () => {
    for (const a of ['127.0.0.1', '::1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.0.1', '100.64.0.1', 'fd00::1', '::ffff:127.0.0.1']) expect(isLocalPeer(a)).toBe(true);
    for (const a of ['8.8.8.8', '172.32.0.1', '100.128.0.1', '2001:db8::1', 'not-an-ip', '']) expect(isLocalPeer(a)).toBe(false);
  });
});
