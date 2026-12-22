// Project/toolchain validation. No account credentials are written to source.
const fs = require('fs');
const os = require('os');
const path = require('path');
const CI_VERSION = '2.1.31';
const ignores = ['node_modules/**/*', '.git/**/*', 'output/**/*', '**/*.key', '**/*.pem',
  '**/.env', '**/.env.*', '**/preview.credentials.json', '**/project.private.config.json'];
function inside(root, target) {
  const rel = path.relative(root, target);
  return rel === '' || (!rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel));
}
function canonical(target) {
  target = path.resolve(target);
  if (fs.existsSync(target)) return fs.realpathSync(target);
  return path.join(canonical(path.dirname(target)), path.basename(target));
}
function assertNoExternalLinks(root) {
  const skip = new Set(['node_modules', '.git']);
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) {
        let target;
        try {
          target = fs.realpathSync(full);
        } catch {
          throw new Error('broken symlink: ' + path.relative(root, full) + '; fix or remove it');
        }
        if (!inside(root, target)) {
          throw new Error('symlink points outside the project, packaging refused: ' + path.relative(root, full) +
            ' -> ' + target + '; credential-name filtering matches the link name and cannot catch the link target');
        }
      } else if (entry.isDirectory() && !skip.has(entry.name)) {
        walk(full);
      }
    }
  };
  walk(root);
}
function projectInfo(input) {
  if (!input) throw new Error('project-dir is required');
  const root = fs.realpathSync(path.resolve(input));
  const config = JSON.parse(fs.readFileSync(path.join(root, 'project.config.json'), 'utf8'));
  const source = fs.realpathSync(path.resolve(root, config.miniprogramRoot || '.'));
  if (!inside(root, source)) throw new Error('miniprogramRoot must be inside the project directory');
  if (!fs.existsSync(path.join(source, 'app.json'))) throw new Error('source root is missing app.json; framework projects must run their own build first');
  assertNoExternalLinks(root);
  return { root, source, config };
}
function ciHome() {
  return path.resolve(process.env.MINIPROGRAM_CI_HOME || path.join(
    process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'), 'wechat-miniprogram', 'ci-' + CI_VERSION));
}
function loadCI() {
  const modulePath = path.join(ciHome(), 'node_modules', 'miniprogram-ci');
  const version = JSON.parse(fs.readFileSync(path.join(modulePath, 'package.json'), 'utf8')).version;
  if (version !== CI_VERSION) throw new Error('miniprogram-ci@' + CI_VERSION + ' is required; run node setup.mjs <project-dir>');
  return require(modulePath);
}
function outputPath(input, root) {
  if (!input) throw new Error('an output path outside the project directory is required');
  const out = canonical(input);
  if (inside(root, out)) throw new Error('output must be outside the project directory');
  if (fs.existsSync(out)) throw new Error('output already exists; use a new file name to avoid reusing stale evidence');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  return out;
}
function options(args, allowed) {
  const result = {};
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i];
    if (!allowed.includes(key) || !args[i + 1] || args[i + 1].startsWith('--') || key in result) {
      throw new Error('unknown, duplicate, or missing-value argument: ' + key);
    }
    result[key] = args[i + 1];
  }
  return result;
}
module.exports = { CI_VERSION, ignores, inside, canonical, assertNoExternalLinks, projectInfo, ciHome, loadCI, outputPath, options };
