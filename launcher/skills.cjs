'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

// Only these reviewed files belong to the launcher. Never use a path read from
// a manifest to decide what to write or delete.
const refs = ['handoff.md', 'recall.md', 'sync.md', 'verification.md'];
const files = ['SKILL.md', ...refs.map(name => 'references/' + name)];
const marker = '.nodicarta-managed.json';
const stat = file => fs.lstatSync(file, { throwIfNoEntry: false });
const result = (status, message) => ({ status, message });

function directory(dir) {
  const entry = stat(dir);
  if (!entry) return false;
  if (!entry.isDirectory() || entry.isSymbolicLink())
    throw new Error('Expected a real directory, without links: ' + dir);
  return true;
}

function checkedPath(value) {
  if (!value || value.split(path.sep === '\\' ? /[/\\]/ : '/').includes('..'))
    throw new Error('Provide a skill directory without parent traversal.');
  const dir = path.resolve(value);
  if (dir === path.parse(dir).root) throw new Error('A filesystem root cannot be a skill directory.');
  const parents = [];
  for (let part = dir; path.dirname(part) !== part; part = path.dirname(part)) parents.push(part);
  for (const part of parents.reverse()) directory(part);
  return dir;
}

function read(file) {
  const entry = fs.lstatSync(file);
  if (!entry.isFile() || entry.nlink !== 1 || entry.size > 1024 * 1024)
    throw new Error('Expected a regular, unlinked skill file under 1 MiB: ' + file);
  return fs.readFileSync(file);
}

function exactLayout(dir, managed) {
  const names = fs.readdirSync(dir);
  if (names.length !== (managed ? 3 : 2) || !names.includes('SKILL.md') ||
      !names.includes('references') || (managed && !names.includes(marker))) return false;
  const sub = path.join(dir, 'references');
  if (!directory(sub)) return false;
  const children = fs.readdirSync(sub);
  return children.length === refs.length && refs.every(name => children.includes(name));
}

function contents(dir) {
  return Object.fromEntries(files.map(name => [name, read(path.join(dir, name))]));
}

function manifest(data) {
  const hashes = Object.fromEntries(files.map(name => [
    name, createHash('sha256').update(data[name]).digest('hex')
  ]));
  return JSON.stringify({ format: 'nodicarta-launcher/v1', hashes }, null, 2) + '\n';
}

function owned(dir, expected) {
  return directory(dir) && exactLayout(dir, true) && manifest(contents(dir)) === expected &&
    read(path.join(dir, marker)).equals(Buffer.from(expected));
}

function discard(dir, names) {
  if (!directory(dir)) return;
  directory(path.join(dir, 'references'));
  for (const name of names) fs.unlinkSync(path.join(dir, name));
  if (directory(path.join(dir, 'references'))) fs.rmdirSync(path.join(dir, 'references'));
  fs.rmdirSync(dir);
}

// Stage beside the destination so renames stay on one filesystem. A failed
// promotion restores the old tree. Leave any unexpected content for inspection.
function replace(target, lock, previous, next) {
  const staged = path.join(lock, 'new'), backup = path.join(lock, 'old');
  const created = [];
  let moved = false, promoted = false;
  fs.mkdirSync(lock, { mode: 0o700 });
  try {
    if (next) {
      fs.mkdirSync(staged);
      fs.mkdirSync(path.join(staged, 'references'));
      for (const name of [...files, marker]) {
        fs.writeFileSync(path.join(staged, name), next[name], { flag: 'wx' });
        created.push(name);
      }
      if (!owned(staged, next[marker])) throw new Error('Skill staging verification failed.');
    }
    if (previous) {
      fs.renameSync(target, backup);
      moved = true;
      if (!owned(backup, previous)) throw new Error('Skill files changed during installation.');
    }
    if (stat(target)) throw new Error('Another installation appeared at ' + target);
    if (next) {
      fs.renameSync(staged, target);
      promoted = true;
    }
  } catch (error) {
    if (moved) {
      if (stat(target)) throw new Error('New files appeared. The previous skill is preserved at ' + backup);
      fs.renameSync(backup, target);
    }
    throw error;
  } finally {
    if (next && !promoted) discard(staged, created);
    if (fs.readdirSync(lock).length === 0) fs.rmdirSync(lock);
  }
  if (moved) {
    if (!owned(backup, previous)) throw new Error('Saved unexpected changes at ' + backup);
    discard(backup, [...files, marker]);
    fs.rmdirSync(lock);
  }
}

function syncSkill({ source, root, action }) {
  if (!['install', 'update', 'status', 'remove'].includes(action)) throw new Error('Unknown skill action.');
  root = checkedPath(root);
  const target = path.join(root, 'nodicarta'), lock = path.join(root, '.nodicarta-sync');
  if (stat(lock)) throw new Error('Skill operation in progress or interrupted. Inspect ' + lock);
  const exists = directory(target);
  if (!exists && (action === 'remove' || action === 'status'))
    return result('missing', 'Nodicarta skill is not installed.');

  let bundle;
  if (action !== 'remove') {
    source = checkedPath(source);
    if (!exactLayout(source, false)) throw new Error('Incomplete or unexpected bundled skill files.');
    const distance = path.relative(source, target);
    if (!distance || (!path.isAbsolute(distance) && !distance.startsWith('..' + path.sep)))
      throw new Error('Keep bundled and installed skills separate.');
    bundle = contents(source);
    bundle[marker] = manifest(bundle);
  }

  let previous;
  if (exists) {
    const managed = Boolean(stat(path.join(target, marker)));
    const actual = exactLayout(target, managed) ? manifest(contents(target)) : null;
    const matches = managed && actual && read(path.join(target, marker)).equals(Buffer.from(actual));
    if (!matches) {
      if (!managed && actual && actual === bundle?.[marker] && action !== 'status') {
        fs.writeFileSync(path.join(target, marker), actual, { flag: 'wx' });
        return result('adopted', 'Adopted the identical Nodicarta skill at ' + target);
      }
      const state = managed ? 'modified' : 'unmanaged';
      const message = 'Preserved ' + state + ' Nodicarta skill at ' + target;
      if (action === 'status') return result(state, message);
      throw new Error(message);
    }
    previous = actual;
    if (previous === bundle?.[marker]) return result('current', 'Nodicarta skill is current at ' + target);
    if (action === 'status') return result('outdated', 'A bundled skill update is available for ' + target);
  }
  if (!exists) fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  replace(target, lock, previous, bundle);
  if (action === 'remove') return result('removed', 'Removed the managed Nodicarta skill from ' + target);
  return exists ? result('updated', 'Updated the Nodicarta skill at ' + target)
                : result('installed', 'Installed the Nodicarta skill at ' + target);
}

module.exports = { syncSkill };
