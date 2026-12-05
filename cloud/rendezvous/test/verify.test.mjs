// The rendezvous service's proof of address, run under Node (node --test). The fixtures are a throwaway
// ECDSA P-256 certificate (the PC's kind of key) and an RSA one (the phone's), each with its signature
// of "link-rendezvous-v1:abcd". Their private keys were not kept.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { verifyHello } from '../src/verify.js';

const fixture = (name) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url));

for (const kind of ['ec', 'rsa']) {
  const cert = fixture(`${kind}.der`);
  const sig = fixture(`${kind}.sig`);
  const address = createHash('sha256').update(cert).digest('hex');
  const hello = { t: 'hello', cert: cert.toString('base64'), sig: sig.toString('base64') };

  test(`${kind}: a signature of the challenge proves the address`, async () => {
    assert.equal(await verifyHello({ address, nonce: 'abcd' }, hello), true);
  });

  test(`${kind}: a signature of another challenge does not`, async () => {
    assert.equal(await verifyHello({ address, nonce: 'abce' }, hello), false);
  });

  test(`${kind}: a certificate that hashes to another address does not`, async () => {
    assert.equal(await verifyHello({ address: 'f'.repeat(64), nonce: 'abcd' }, hello), false);
  });
}

test('garbage is refused, not thrown', async () => {
  assert.equal(await verifyHello({ address: 'f'.repeat(64), nonce: 'abcd' }, { cert: 'not base64!', sig: '' }), false);
  assert.equal(await verifyHello({ address: 'f'.repeat(64), nonce: 'abcd' }, {}), false);
});
