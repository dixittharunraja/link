// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDetector, extractHost, frameSize } from './qrScan';
import { installLink } from '../../test/mockLink';

type Win = Window & { BarcodeDetector?: unknown };

afterEach(() => {
  Reflect.deleteProperty(window, 'link');
  delete (window as Win).BarcodeDetector;
});

describe('frameSize', () => {
  it('keeps a small frame as it is', () => {
    expect(frameSize(640, 480)).toEqual({ w: 640, h: 480 });
  });

  it('scales the longer side of a large frame down to 960', () => {
    expect(frameSize(1920, 1080)).toEqual({ w: 960, h: 540 });
    expect(frameSize(1080, 1920)).toEqual({ w: 540, h: 960 });
  });
});

describe('extractHost', () => {
  it('reads a bare address, a short link code and a web address', () => {
    expect(extractHost('  10.0.0.7 ')).toBe('10.0.0.7');
    expect(extractHost('link:10.0.0.5:1716')).toBe('10.0.0.5');
    expect(extractHost('http://host.local:8080/x')).toBe('host.local');
  });

  it('cleans up a web address the URL parser rejects', () => {
    expect(extractHost('http://[bad/path:1')).toBe('[bad');
  });

  it('still hands back the addresses when remembering the scan fails', async () => {
    const rememberGuestScan = vi.fn(() => Promise.reject(new Error('busy')));
    installLink({ rememberGuestScan });
    const fp = 'a'.repeat(64);
    const token = 'b'.repeat(32);
    expect(extractHost(`link:10.0.0.5:1717:${fp}:${token}`)).toBe('10.0.0.5');
    expect(rememberGuestScan).toHaveBeenCalled();
    // The rejection is handled: nothing is left unhandled once it settles.
    await Promise.resolve();
  });
});

describe('createDetector', () => {
  it('is null without BarcodeDetector or when it cannot be built', () => {
    expect(createDetector()).toBeNull();
    (window as Win).BarcodeDetector = class {
      constructor() {
        throw new Error('no qr_code support');
      }
    };
    expect(createDetector()).toBeNull();
  });
});
