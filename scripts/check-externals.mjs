import { readFileSync } from 'node:fs';
const s = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8');
const cnt = (name) => (s.match(new RegExp(`require\\("${name.replace('/', '\\/')}"\\)`, 'g')) || []).length;
for (const name of ['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client']) {
  console.log(`require("${name}")  x${cnt(name)}`);
}
console.log('bundled react internals (throwInvalidHookError):', (s.match(/throwInvalidHookError/g) || []).length);
console.log('bundle bytes:', s.length);
