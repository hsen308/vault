const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const path = require('node:path');

const cacheVersionLine = /^(const cacheVersion = ')[^'\n]+(';)$/m;
const textExtensions = new Set(['.html', '.css', '.js', '.txt', '.json', '.svg']);

function readText(file) {
  return readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
}

module.exports = function versionedWorker(root, files) {
  const worker = readText(path.join(root, 'sw.js'));
  const source = worker.replace(cacheVersionLine, '$1SOURCE_CACHE_VERSION$2');
  const hash = createHash('sha256').update(source);
  for (const file of files) {
    const assetPath = path.join(root, file);
    const content = textExtensions.has(path.extname(file))
      ? readText(assetPath)
      : readFileSync(assetPath);
    hash.update(file).update(content);
  }
  const version = hash.digest('hex').slice(0, 16);
  return source.replace(cacheVersionLine, (_, before, after) => before + version + after);
};
