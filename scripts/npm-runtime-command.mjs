// The pinned Node distribution owns npm. Use its CLI directly on Windows:
// terminating cmd.exe leaves npm extracting into the temporary install tree.
import { win32 } from 'node:path'
export function npmRuntimeCommand(args, platform=process.platform, nodeExecutable=process.execPath) {
  if(platform==='win32') return {
    executable:nodeExecutable,
    args:[win32.join(win32.dirname(nodeExecutable),'node_modules','npm','bin','npm-cli.js'),...args],
    timeout:25*60*1000,
  }
  return {executable:'npm',args,timeout:15*60*1000}
}
