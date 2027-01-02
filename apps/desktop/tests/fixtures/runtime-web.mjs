import { writeFileSync } from 'node:fs'

writeFileSync(process.env.DELTA_TEST_WEB_PID_FILE, String(process.pid))
if (JSON.stringify(process.argv.slice(2)) !== process.env.DELTA_TEST_WEB_EXPECTED_ARGS) {
  process.exit(2)
}

const mode = process.env.DELTA_TEST_WEB_MODE
if (mode === 'delay') {
  await new Promise(resolve => setTimeout(resolve, Number(process.env.DELTA_TEST_WEB_DELAY_MS)))
} else if (mode === 'invalid') {
  process.stdout.write('delta kernel: https://127.0.0.1:4321/?token=secret\n')
} else if (mode === 'exit') {
  process.exit(1)
} else {
  process.stdout.write(`delta kernel: ${process.env.DELTA_TEST_WEB_URL || 'http://127.0.0.1:4321/?token=secret'}\n`)
  setInterval(() => {}, Number(process.env.DELTA_TEST_WEB_INTERVAL_MS))
}
