import fs from 'node:fs';
import path from 'node:path';
const root = process.cwd();
const version = '0.3.0-alpha.8';
const required = [
  'adapters/godot/addons/droidbridge/plugin.cfg',
  'adapters/godot/addons/droidbridge/DroidBridge.gd',
  'adapters/godot/README.md',
  'adapters/flutter/pubspec.yaml',
  'adapters/flutter/lib/droidbridge_debug.dart',
  'adapters/flutter/README.md',
  'adapters/react-native/package.json',
  'adapters/react-native/README.md',
  'adapters/capacitor/package.json',
  'adapters/capacitor/README.md',
  'examples/godot-sample/project.godot',
  'docs/API.md',
  'docs/EXAMPLES.md',
];
let failed = false;
for (const file of required) {
  if (!fs.existsSync(path.join(root, file))) { console.error(`missing ${file}`); failed = true; }
}
for (const file of required.filter(f => fs.existsSync(path.join(root, f)))) {
  const text = fs.readFileSync(path.join(root, file), 'utf8');
  if (/(package\.json|pubspec\.yaml|plugin\.cfg)$/.test(file) && !text.includes(version)) {
    console.error(`version ${version} missing in ${file}`); failed = true;
  }
}
if (failed) process.exit(1);
console.log(`adapter check passed for ${version}`);
