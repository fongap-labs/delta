if (process.env.DELTA_TEST_RUNTIME_DELAY_MS) {
  await new Promise(resolve => setTimeout(resolve, Number(process.env.DELTA_TEST_RUNTIME_DELAY_MS)))
}

if (process.env.DELTA_TEST_RUNTIME_FAILURE === '1') {
  process.exitCode = 7
} else {
  process.stdout.write('DSH 0.4.0-rc.1\n')
}
