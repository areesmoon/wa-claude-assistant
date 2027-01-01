#!/usr/bin/env node
// CLI instance dispatch: node ~/wa-dispatch/gw.js <perintah> ... (~/wa-dispatch = symlink ke folder ini). Isi perintah: core/gw-cli.js
import path from 'path';
import { fileURLToPath } from 'url';
// Selalu instance ini, WA_DATA warisan dari proses lain (mis. tmux buatan waker) diabaikan.
process.env.WA_DATA = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'dispatch');
await import('../core/gw-cli.js');
