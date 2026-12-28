// House style: single quotes, no semicolons at line ends, lines to 80 characters.
import { globSync, readFileSync, writeFileSync } from 'node:fs'

const check = process.argv.includes('--check')
const wrong = []
for (const file of globSync('{src,test}/**/*.mjs')) {
  const text = readFileSync(file, 'utf8')
  const styled = text.replaceAll('"', "'").replaceAll(/;$/gm, '')
  const long = styled.split('\n').some((line) => line.length > 80)
  if (styled === text && !long) continue
  wrong.push(long ? `${file} (a line is over 80 characters)` : file)
  if (!check) writeFileSync(file, styled)
}
for (const file of wrong) console.log(`[warn] ${file}`)
if (wrong.length) console.log('Style issues found. Run npm run format to fix.')
else console.log('All files use the house style.')
process.exitCode = check && wrong.length ? 1 : 0
