export function createPortableCliLauncher(executable = 'Delta.exe', command = 'delta'): string {
  return [
    '@echo off',
    'setlocal',
    `set "DELTA_CLI_NAME=${command}"`,
    'set "DELTA_PORTABLE=1"',
    'set "DELTA_PORTABLE_ROOT=%~dp0.."',
    'set "DELTA_HOME=%~dp0..\\Data\\Home"',
    'set "DSH_HOME=%~dp0..\\Data\\Home"',
    'set "DSH_DESKTOP_USER_DATA_DIR=%~dp0..\\Data\\UserData"',
    'set "APPDATA=%~dp0..\\Data\\UserData"',
    'set "LOCALAPPDATA=%~dp0..\\Data\\UserData"',
    'set "TEMP=%~dp0..\\Data\\Temp"',
    'set "TMP=%~dp0..\\Data\\Temp"',
    'set "ELECTRON_RUN_AS_NODE=1"',
    `"%~dp0${executable}" --expose-internals "%~dp0resources\\app.asar\\dsh\\node_modules\\@deepseek-ai\\dsh-desktop-host\\lib\\cli.js" %*`,
    'set "DELTA_CLI_EXIT_CODE=%ERRORLEVEL%"',
    'endlocal & exit /b %DELTA_CLI_EXIT_CODE%',
    '',
  ].join('\r\n')
}
