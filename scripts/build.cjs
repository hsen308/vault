const { copyFileSync, mkdirSync, readFileSync, writeFileSync } = require('node:fs');
const path = require('node:path');
const files = require('./assets.cjs');

const root = path.join(__dirname, '..');
const output = path.join(root, 'dist');

mkdirSync(output, { recursive: true });
for (const file of files) copyFileSync(path.join(root, file), path.join(output, file));
writeFileSync(path.join(output, 'sw.js'), require('./worker-source.cjs')(root, files));
console.log('Built Vault in dist/');
