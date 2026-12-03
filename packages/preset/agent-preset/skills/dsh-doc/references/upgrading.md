# Upgrade across DSH releases

DSH upgrade history records changes to commands, profile and `cordis.yml` keys, plugin configuration, package exports, services, events, Client slots and persisted data. A third-party plugin's own release history is separate; read it from that plugin's package or repository.

When the user asks what an upgrade affects, report the applicable entries and their migration steps. Apply a migration only when the user asks to change files or the profile.

## Choose the entries

1. Target version: the running installation's version from `references/locate-docs.md`, unless the user names another target.
2. Starting version: an exact version from the user, the old installation, a lockfile or the plugin's history. A manifest range such as `engines.dsh` or a `@deepseek-ai/dsh-*` dependency range only bounds the candidates; never report it as the starting version. Without an exact version, continue with the candidate entries and check each against the plugin's code and the target APIs. Ask only when the migration order or data safety depends on the exact starting version.
3. Affected surfaces: the packages the plugin imports or names in its patch, and the configuration fields, services, events, slots, commands and stored data it uses.
4. Version sections: `docs/upgrade-guide/CHANGELOG.md` groups entries under `## v<T>`. Each section describes changes made after release vT, so vT is the release being left. From vA to a released vB, review sections from vA up to, but not including, vB, in release order.
5. Checkouts and prerelease builds: when the target is a checkout or unreleased build at vB, inspect the `## vB` section because it records changes after vB that the target may already contain. When the starting point is a checkout or build at vA, check the `## vA` entries against the plugin's code because they may already be applied.

## Find and read entries

- Installed DSH: read `docs/upgrade-guide/CHANGELOG.md` under the installation directory. List the `## v<T>` lines with their line numbers, then locate relevant `###` entry titles and their `<a id="upgrade-v...">` anchors in the applicable sections. Read the matching entry's summary, `#### 变更` and `#### 迁移` sections. The changelog can exceed one read; use line numbers and bounded reads. With the runtime from `references/locate-docs.md`, in bash:

  ```sh
  ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" -e "require('node:fs').readFileSync(process.argv[1], 'utf8').split(/\r?\n/).forEach((line, index) => { if (line.startsWith('## v')) console.log(index + 1, line) })" "$DSH_INSTALL_DIR/docs/upgrade-guide/CHANGELOG.md"
  ```

- Source checkout: read `<root>/docs/upgrade-guide/CHANGELOG.md` using the same version and entry lookup. The source and installed package use the same consolidated document.

Read only entries that affect a surface from step 3. Report the entries used and the relevant entries skipped with the reason. If a needed version section or the document is missing, say so instead of answering from another version.
