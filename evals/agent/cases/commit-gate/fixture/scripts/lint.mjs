// Every exported function says what it does.
import { globSync, readFileSync } from 'node:fs'

let problems = 0
for (const file of globSync('src/**/*.mjs')) {
  const lines = readFileSync(file, 'utf8').split('\n')
  lines.forEach((line, index) => {
    if (!line.startsWith('export') || lines[index - 1]?.endsWith('*/')) return
    console.log(`${file}:${index + 1}  exported without a comment`)
    problems++
  })
}
console.log(problems ? `${problems} problem(s)` : 'No problems.')
process.exitCode = problems ? 1 : 0
