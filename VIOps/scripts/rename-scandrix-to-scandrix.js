#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const { execSync, spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');

const skipDirs = new Set([
  'node_modules',
  '.git',
  '.scandrix-workspace',
  '.next',
  'dist',
  'build',
  '.turbo',
]);

function preserveCaseReplace(match) {
  if (match === match.toUpperCase()) return 'SCANDRIX';
  if (match === match.toLowerCase()) return 'scandrix';
  if (match[0] === match[0].toUpperCase()) return 'Scandrix';
  return 'scandrix';
}

function replaceContent(content) {
  // Replace plain word 'scandrix' with preserved-case replacement
  content = content.replace(/scandrix/gi, (m) => preserveCaseReplace(m));
  // Replace package scope @scandrix/ -> @scandrix/
  content = content.replace(/@scandrix\//gi, (m) => {
    const repl = '@scandrix/';
    // handle uppercase variant
    if (m === m.toUpperCase()) return '@SCANDRIX/';
    if (m[1] && m[1] === m[1].toUpperCase()) return '@Scandrix/';
    return repl;
  });
  return content;
}

function isBinary(buf) {
  for (let i = 0; i < Math.min(buf.length, 8000); i++) {
    if (buf[i] === 0) return true;
  }
  return false;
}

function walk(dir, cb) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const e of entries) {
    const name = e.name;
    if (skipDirs.has(name)) continue;
    const full = path.join(dir, name);
    if (e.isDirectory()) {
      cb(full, true);
      walk(full, cb);
    } else if (e.isFile()) {
      cb(full, false);
    }
  }
}

function git(cmd) {
  try {
    return execSync(cmd, { cwd: ROOT, stdio: 'pipe' }).toString();
  } catch (e) {
    // console.error('git error:', cmd, e.message);
    throw e;
  }
}

function computeNewName(name) {
  return name.replace(/scandrix/gi, (m) => preserveCaseReplace(m));
}

function main() {
  console.log('Starting rename: scandrix -> scandrix');

  // Create branch
  try {
    git('git rev-parse --is-inside-work-tree');
    try {
      git('git checkout -b rename/scandrix');
      console.log('Created branch rename/scandrix');
    } catch (e) {
      console.log('Branch may already exist; continuing on current branch');
    }
  } catch (e) {
    console.log('Not a git repo or git not available; file renames will be filesystem-only');
  }

  const renameOps = [];
  const modifiedFiles = [];

  walk(ROOT, (fullPath, isDir) => {
    const rel = path.relative(ROOT, fullPath);
    // Skip binary files and large files
    try {
      const stat = fs.statSync(fullPath);
      if (!isDir && stat.size > 10 * 1024 * 1024) return; // skip >10MB
    } catch (e) {
      return;
    }

    // Queue renames for files/dirs with scandrix in name
    const base = path.basename(fullPath);
    if (/scandrix/i.test(base)) {
      const newBase = computeNewName(base);
      const target = path.join(path.dirname(fullPath), newBase);
      renameOps.push({ from: fullPath, to: target });
    }

    if (!isDir) {
      // read and replace
      try {
        const buf = fs.readFileSync(fullPath);
        if (isBinary(buf)) return;
        const txt = buf.toString('utf8');
        if (/scandrix/i.test(txt) || /@scandrix\//i.test(txt)) {
          const out = replaceContent(txt);
          if (out !== txt) {
            fs.writeFileSync(fullPath, out, 'utf8');
            modifiedFiles.push(rel);
            console.log('Updated', rel);
          }
        }
      } catch (e) {
        console.error('Failed to process', fullPath, e.message);
      }
    }
  });

  // Perform renames (files first, then directories)
  // Sort by path depth descending for safe renames
  renameOps.sort((a, b) => b.from.split(path.sep).length - a.from.split(path.sep).length);
  for (const op of renameOps) {
    const relFrom = path.relative(ROOT, op.from);
    const relTo = path.relative(ROOT, op.to);
    try {
      // ensure target directory exists
      const td = path.dirname(op.to);
      if (!fs.existsSync(td)) fs.mkdirSync(td, { recursive: true });
      // Use git mv if available
      try {
        git(`git mv "${op.from}" "${op.to}"`);
        console.log('git mv', relFrom, '→', relTo);
      } catch (e) {
        fs.renameSync(op.from, op.to);
        console.log('fs rename', relFrom, '→', relTo);
      }
    } catch (e) {
      console.error('Failed rename', relFrom, e.message);
    }
  }

  console.log('Rename complete. Modified files:', modifiedFiles.length);
  if (modifiedFiles.length > 0) console.log('Sample:', modifiedFiles.slice(0, 20));

  console.log('Done. Review changes and run `git status` / tests.');
}

main();
