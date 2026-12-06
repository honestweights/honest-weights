// Makes a TLS certificate for this machine's local names and addresses, so the
// coordinator can serve HTTPS on a home network. Browsers only offer WebGPU on
// HTTPS pages (or localhost), so this is what lets other devices use their GPU.
//
// Uses mkcert when it is installed, because its certificates are trusted by any
// device that has installed mkcert's root certificate. Falls back to a
// self-signed certificate from openssl, which every browser will warn about.

import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';

export function localNames() {
  const names = new Set(['localhost', '127.0.0.1', '::1']);
  const hostname = os.hostname();
  if (hostname) names.add(hostname.endsWith('.local') ? hostname : `${hostname}.local`);
  for (const addresses of Object.values(os.networkInterfaces())) {
    for (const address of addresses ?? []) {
      if (address.family === 'IPv4' && !address.internal) names.add(address.address);
    }
  }
  return [...names];
}

const isIp = (name) => /^[\d.]+$/.test(name) || name.includes(':');

function run(command, args) {
  execFileSync(command, args, { stdio: ['ignore', 'ignore', 'pipe'] });
}

// Returns { cert, key, issuer, names, rootCA }. Reuses the certificate in `dir`
// until this machine's addresses change.
export function ensureCertificate(dir) {
  const names = localNames();
  const certFile = path.join(dir, 'cert.pem');
  const keyFile = path.join(dir, 'key.pem');
  const metaFile = path.join(dir, 'meta.json');
  mkdirSync(dir, { recursive: true });

  let meta = null;
  try {
    meta = JSON.parse(readFileSync(metaFile, 'utf8'));
  } catch {
    // no certificate yet
  }
  const fresh = meta && existsSync(certFile) && existsSync(keyFile) && JSON.stringify(meta.names) === JSON.stringify(names);

  if (!fresh) {
    meta = { names, issuer: 'self-signed', rootCA: null };
    try {
      const caRoot = execFileSync('mkcert', ['-CAROOT'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
      const rootCA = path.join(caRoot, 'rootCA.pem');
      if (!existsSync(rootCA)) throw new Error('mkcert has no root certificate yet');
      run('mkcert', ['-cert-file', certFile, '-key-file', keyFile, ...names]);
      meta.issuer = 'mkcert';
      meta.rootCA = rootCA;
    } catch {
      const san = names.map((name) => `${isIp(name) ? 'IP' : 'DNS'}:${name}`).join(',');
      run('openssl', [
        'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '90',
        '-keyout', keyFile, '-out', certFile,
        '-subj', '/CN=gpu-swarm local',
        '-addext', `subjectAltName=${san}`,
      ]);
    }
    chmodSync(keyFile, 0o600);
    writeFileSync(metaFile, JSON.stringify(meta, null, 2));
  }

  return { ...meta, cert: readFileSync(certFile), key: readFileSync(keyFile) };
}
