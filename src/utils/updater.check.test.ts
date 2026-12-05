import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkForUpdates, CURRENT_VERSION } from './updater';

// The release check against a stubbed fetch: no test reaches the network.
function stubFetch(response: { status?: number; ok?: boolean; statusText?: string; json?: unknown } | Error) {
  const fetchMock = vi.fn(() =>
    response instanceof Error
      ? Promise.reject(response)
      : Promise.resolve({
          status: response.status ?? 200,
          ok: response.ok ?? true,
          statusText: response.statusText ?? 'OK',
          json: () => Promise.resolve(response.json),
        }),
  );
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('checkForUpdates', () => {
  it('reports a newer release with its assets', async () => {
    const fetchMock = stubFetch({
      json: {
        tag_name: 'v999.0.0',
        name: 'Link 999',
        body: 'Notes',
        published_at: '2026-01-01',
        html_url: 'https://example.invalid/r',
        assets: [{ name: 'link.apk', size: 10, browser_download_url: 'https://example.invalid/link.apk', extra: 1 }],
      },
    });
    const result = await checkForUpdates();
    expect(fetchMock).toHaveBeenCalledWith(expect.stringMatching(/\/releases\/latest$/), expect.anything());
    expect(result.hasUpdate).toBe(true);
    expect(result.latestVersion).toBe('999.0.0');
    expect(result.release?.assets).toEqual([{ name: 'link.apk', size: 10, browser_download_url: 'https://example.invalid/link.apk' }]);
  });

  it('is up to date when the latest release is this version, and fills in missing fields', async () => {
    stubFetch({ json: { tag_name: `v${CURRENT_VERSION}` } });
    const result = await checkForUpdates();
    expect(result.hasUpdate).toBe(false);
    expect(result.release?.name).toBe(`Link v${CURRENT_VERSION}`);
    expect(result.release?.assets).toEqual([]);
    expect(result.release?.htmlUrl).toMatch(/\/releases$/);
  });

  it('says when nothing is published, or the release names no version', async () => {
    stubFetch({ status: 404, ok: false });
    expect((await checkForUpdates()).error).toBe('No releases published yet.');
    stubFetch({ json: { tag_name: 'nightly', name: 'Nightly', body: '' } });
    expect((await checkForUpdates()).error).toMatch(/does not say which version/);
  });

  it('turns HTTP and network failures into an error result instead of throwing', async () => {
    stubFetch({ status: 500, ok: false, statusText: 'Server Error' });
    expect(await checkForUpdates()).toMatchObject({ hasUpdate: false, error: 'HTTP 500: Server Error' });
    stubFetch(new Error('offline'));
    expect((await checkForUpdates()).error).toBe('offline');
  });
});
