const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Config = require('../src/core/config');

function configDirectory(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-config-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('set creates and replaces config.json with the committed settings', (t) => {
  const dir = path.join(configDirectory(t), 'settings');
  const cfg = new Config(dir);
  cfg.set({ workDir: 'projects' });
  const saved = cfg.set({ preflight: false });

  assert.strictEqual(saved, cfg.data);
  assert.equal(saved.workDir, 'projects');
  assert.equal(saved.preflight, false);
  assert.deepEqual(JSON.parse(fs.readFileSync(cfg.file, 'utf8')), saved);
  assert.deepEqual(new Config(dir).data, saved);
  assert.deepEqual(fs.readdirSync(dir), ['config.json']);
});

for (const failure of ['partial write', 'rename']) {
  test(`set preserves memory and disk after a ${failure} failure`, (t) => {
    const dir = configDirectory(t);
    const original = '{"preflight":true,"workDir":"projects"}\n';
    fs.writeFileSync(path.join(dir, 'config.json'), original);
    const cfg = new Config(dir);
    const before = cfg.data;
    const error = new Error(failure);

    if (failure === 'partial write') {
      const write = fs.writeFileSync;
      t.mock.method(fs, 'writeFileSync', (file) => {
        write(file, '{"preflight":');
        throw error;
      });
    } else {
      t.mock.method(fs, 'renameSync', (temp, target) => {
        assert.equal(path.dirname(temp), dir);
        assert.notEqual(temp, target);
        assert.equal(target, cfg.file);
        assert.equal(JSON.parse(fs.readFileSync(temp, 'utf8')).preflight, false);
        throw error;
      });
    }

    assert.throws(() => cfg.set({ preflight: false }), (err) => err === error);
    assert.equal(fs.readFileSync(cfg.file, 'utf8'), original);
    assert.strictEqual(cfg.data, before);
    assert.equal(cfg.data.preflight, true);
    assert.deepEqual(fs.readdirSync(dir), ['config.json']);
  });
}
