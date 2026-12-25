# Locating documentation and source

Trust the running installation, not an unrelated checkout in the current working directory. Query read-only and state the files and versions you used. The Host file-read tool can read Desktop's `app.asar`; for long files use an offset and a length.

## Confirm the installation

Print only the variables you need: in Bash `printf '%s\n' "$DSH_PROFILE" "$DSH_INSTALL_DIR" "$DSH_NODE_EXECUTABLE"`; in PowerShell `$env:DSH_PROFILE; $env:DSH_INSTALL_DIR; $env:DSH_NODE_EXECUTABLE`. Keep the Base directory the loaded skill reported. `DSH_PROFILE=desktop` means the Desktop configuration (including a development launch); `web` may come from npm or from source. Configuration and distribution method do not correspond one-to-one: verify the ASAR or a checkout marker. `DSH_PROFILE_DIR` holds user configuration and plugins, not the installation root. Standard and Creator are Agent modes, not installation layouts.

When `cordis_inspect` is available, read the running version from the Host's `Runtime.getVersion`. Verify that `DSH_INSTALL_DIR/package.json` names `@deepseek-ai/dsh` and that its `version` is the running CLI package version. A same-named package under the configuration directory's node_modules may be stale and does not prove the running version. Resolve symbolic links before comparing paths. A missing environment variable does not mean the configuration or source is absent; validate candidates from the skill location or an inspected package directory, and name what you could not locate. Never change configuration just to obtain a tool.

## Source checkout

A source launch usually points `DSH_INSTALL_DIR` at `<root>/apps/cli`. Verify `<root>/pnpm-workspace.yaml`, the root package.json name `delta` (upstream historical checkouts used `@deepseek-ai/dsh-root`), and the CLI package.json name `@deepseek-ai/dsh`. You can also locate a candidate root five levels up from the skill's real directory `<root>/packages/preset/agent-preset/skills/dsh-doc`, then verify the same markers; a matching directory name alone does not prove the running installation.

Read `<root>/docs/user/index.md` and `<root>/docs/upgrade-guide/CHANGELOG.md`; `apps/cli/docs` need not exist in a checkout. Locate a package under packages by its exact `name` in the workspace `package.json` files, and read its README.md and the owning files under src/; do not assume every package resolves from apps/cli/node_modules. Use the verified CLI version and state where the checkout came from.

## npm installation

Outside the ASAR, verify the CLI manifest in DSH_INSTALL_DIR and the packed docs/; do not infer an npm installation merely from a missing checkout marker. Read `DSH_INSTALL_DIR/docs/user/index.md` and `DSH_INSTALL_DIR/docs/upgrade-guide/CHANGELOG.md`.

Resolve a delivered package's package.json from the installation anchor with the runtime command below, then read README.md and src/ when present; lib/ holds built code. A pure configuration package may ship a patch file instead. Do not resolve from the shell's current directory or an assumed global npm prefix. When the anchor cannot resolve a package, it may be a user plugin; prefer the package directory Inspect returned.

## Desktop

For a packaged Desktop, verify that the installation or skill path lies inside app.asar and that the designated runtime reports `process.versions.electron`. A development launch goes through the source path once a checkout marker confirms it. Inside the archive DSH_INSTALL_DIR still names the CLI package directory; read the manifest and both documents above through the Host file-read tool, and resolve other packages to read their README and src/.

Native grep/glob, ls, cat, or Node from PATH cannot traverse an ASAR. Do not unpack the application to answer a question. For directory or bounded searches use `DSH_NODE_EXECUTABLE` with `ELECTRON_RUN_AS_NODE=1`; ordinary Node ignores that environment setting.

## Resolve packages with the runtime

When Inspect is available, filter `Config.listConfigs` by name and query the entry for packageDir; otherwise use the verified installation anchor and executable. Bash:

```sh
ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" -e "console.log(require('node:path').dirname(require.resolve(process.argv[1] + '/package.json', { paths: [process.env.DSH_INSTALL_DIR] })))" @deepseek-ai/dsh-tool-bash
```

PowerShell must redirect output and wait for the exit code; Windows Desktop Electron is a GUI program and `&` cannot be relied on to wait. Replace the script and arguments for other reads:

```powershell
$script = @'
console.log(require('node:path').dirname(require.resolve(process.argv[1] + '/package.json', { paths: [process.env.DSH_INSTALL_DIR] })))
'@
$arguments = @('@deepseek-ai/dsh-tool-bash')
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$start = [System.Diagnostics.ProcessStartInfo]::new($env:DSH_NODE_EXECUTABLE)
foreach ($argument in @('-e', $script, '--') + $arguments) { $start.ArgumentList.Add($argument) }
$start.Environment['ELECTRON_RUN_AS_NODE'] = '1'
$start.UseShellExecute = $false
$start.RedirectStandardOutput = $true
$start.RedirectStandardError = $true
$start.StandardOutputEncoding = [System.Text.Encoding]::UTF8
$start.StandardErrorEncoding = [System.Text.Encoding]::UTF8
$process = [System.Diagnostics.Process]::Start($start)
$stderr = $process.StandardError.ReadToEndAsync()
$stdout = $process.StandardOutput.ReadToEnd()
$process.WaitForExit()
[Console]::Out.Write($stdout)
[Console]::Error.Write($stderr.Result)
exit $process.ExitCode
```

Without an executable or anchor, do not substitute an unrelated Node from PATH; use Inspect or read the verified files directly. Finding a checkout from the skill alone does not prove the running CLI version. Before using the skill package's version, verify that `../../package.json` relative to the skill Base names `@deepseek-ai/dsh-agent-preset`. For a custom or single-executable layout, report only the paths and versions you verified.

## Bounded queries

Read one file at a time. Outside the ASAR search only an explicit small directory; inside it, call `require('node:fs').readdirSync(dir).slice(0, 200)` through the runtime above. When searching, first skip oversized files with `fs.statSync(file).size` (for example above 1 MiB), then match literal words line by line with `fs.readFileSync(file, 'utf8')`, printing each file path at most once, up to 20 matching lines of at most 200 characters each, and a truncation note. Never scan or print the whole package tree. For long files use the read tool's offset. Read the installed upgrade index before choosing a guide, per `references/upgrading.md`; when it is missing, say so instead of citing another version.
