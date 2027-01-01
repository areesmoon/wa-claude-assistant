#!/usr/bin/env node
// CLI instance gateway: node ~/wa-gateway/gw.js <perintah> ... (~/wa-gateway = symlink ke folder ini). Isi perintah: core/gw-cli.js
import path from 'path';
import { fileURLToPath } from 'url';
// Selalu instance ini, WA_DATA warisan dari proses lain (mis. tmux buatan waker) diabaikan.
process.env.WA_DATA = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'gateway');
await import('../core/gw-cli.js');
