// 사용법: node render-info.mjs posts/info-<이름>.json  → out/<이름>/01.png ...
import {readFileSync, writeFileSync, mkdirSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {basename} from 'node:path';
const file = process.argv[2];
const post = JSON.parse(readFileSync(file, 'utf8'));
const name = basename(file, '.json');
mkdirSync(`out/${name}`, {recursive: true});
post.slides.forEach((slide, i) => {
  const n = String(i + 1).padStart(2, '0');
  const propsFile = `out/${name}/.props-${n}.json`;
  writeFileSync(propsFile, JSON.stringify({account: post.account, slide, page: i + 1, total: post.slides.length}));
  execFileSync('npx', ['remotion', 'still', 'InfoCard', `out/${name}/${n}.png`, `--props=${propsFile}`, '--log=error'], {stdio: ['ignore', 'ignore', 'inherit']});
  console.log(`✓ out/${name}/${n}.png`);
});
