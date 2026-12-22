const fs = require('fs');
const path = require('path');

const TARGET_DIRS = [
  path.join(__dirname, '..', 'src', 'controllers'),
  path.join(__dirname, '..', 'src', 'routes')
];

function walkJs(dir) {
  let results = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) results = results.concat(walkJs(full));
    else if (entry.isFile() && entry.name.endsWith('.js')) results.push(full);
  }
  return results;
}

let totalDupes = 0;

for (const dir of TARGET_DIRS) {
  const files = walkJs(dir);
  for (const file of files) {
    const content = fs.readFileSync(file, 'utf8');
    const lines = content.split(/\r?\n/);
    const map = new Map();

    lines.forEach((line, idx) => {
      const m = line.match(/^\s*exports\.([A-Za-z0-9_$]+)\s*=/);
      if (m) {
        const name = m[1];
        if (!map.has(name)) map.set(name, []);
        map.get(name).push(idx + 1);
      }
    });

    for (const [name, lineNums] of map.entries()) {
      if (lineNums.length > 1) {
        totalDupes++;
        const rel = path.relative(path.join(__dirname, '..'), file);
        console.error(`DUPLICATE: ${rel} -> exports.${name} at lines ${lineNums.join(', ')}`);
      }
    }
  }
}

if (totalDupes > 0) {
  console.error(`\nFound ${totalDupes} duplicate export(s).`);
  process.exit(1);
} else {
  console.log('OK: 0 duplicate exports found in src/controllers and src/routes.');
  process.exit(0);
}
