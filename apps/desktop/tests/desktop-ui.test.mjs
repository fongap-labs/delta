import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { applyDeltaDesktopUi } from '../../web/scripts/apply-delta-desktop-ui.mjs'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const workRoot = join(repoRoot, '.work')

const fishLogo = '(0,react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives_client.FishLogo,{size:24})'
const toggleIcon = '(0,react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives_client.IconPanelLeftOutlineRegular,{className:SidebarRoot_module_css_default.panelIcon,size:wide||windowsTitlebar?16:18})'
const scrollFade = ',(0,react_jsx_runtime.jsx)(`span`,{className:SidebarRoot_module_css_default.scrollFade,"aria-hidden":`true`})'

function sidebarFixture() {
  return [
    'const fish=[',
    `${fishLogo},${fishLogo},${fishLogo},`,
    `${toggleIcon},`,
    'const logoRow=jsxs(`div`,{className:SidebarRoot_module_css_default.logoRow,children:[wide&&(()=>{const identity=jsx(`span`,{})})(),!darwinDesktop&&toggle]});',
    `const scroll=jsxs(\`div\`,{children:[renderSlot(\`region\`)]${scrollFade})]});`,
    'const menu=jsxs(`button`,{onClick:()=>{trackEntryClick({menu_name:`more`,position:`sidebar`});setOpen(value=>!value)},children:[(0,react_jsx_runtime.jsx)(`span`,{className:SidebarRoot_module_css_default.panelGlyph,children:icon}),wide&&(0,react_jsx_runtime.jsx)(`span`,{className:SidebarRoot_module_css_default.panelTitle,children:label})]})}),children:renderSlot(`sidebar.panellist.actions`,{})})',
  ].join('\n')
}

function conversationFixture() {
  return 'const hero=jsxs(`div`,{className:HeroShell_module_css_default.headline,children:[(0,react_jsx_runtime.jsx)(`span`,{className:HeroShell_module_css_default.fishHitbox,children:renderSlot(`conversation.hero.brand.mark`,{size:34},{fallback:(0,react_jsx_runtime.jsx)(HeroFish,{hovering})})}),(0,react_jsx_runtime.jsxs)(`span`,{className:HeroShell_module_css_default.titleGroup,children:[title,headline===void 0&&(0,react_jsx_runtime.jsx)(`span`,{className:HeroShell_module_css_default.previewBadge,children:t(`hero.preview`)})]})]}),(0,react_jsx_runtime.jsx)(`div`,{className:HeroShell_module_css_default.body})})'
}

test('desktop UI patch replaces upstream brand and more surfaces without hiding them', t => {
  mkdirSync(workRoot, { recursive: true })
  const root = mkdtempSync(join(workRoot, 'desktop-ui-patch-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const sidebarPath = join(root, 'sidebar.js')
  const conversationPath = join(root, 'conversation.js')
  const accountPath = join(root, 'account.js')
  writeFileSync(sidebarPath, sidebarFixture())
  writeFileSync(conversationPath, conversationFixture())
  writeFileSync(accountPath, 'items:[{id:`settings`,label:t(`settings`)},{id:`contact`,label:t(`contactUs`),icon:(0,react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives_client.IconPaperPlaneOutlineRegular,{size:14})},...signedIn?[{id:`signout`}]:[{id:`signin`}]]')

  applyDeltaDesktopUi({ sidebarBundlePath: sidebarPath, conversationBundlePath: conversationPath, accountBundlePath: accountPath })

  const sidebar = readFileSync(sidebarPath, 'utf8')
  assert.doesNotMatch(sidebar, /FishLogo|IconPanelLeftOutlineRegular,I|scrollFade|panelGlyph|panelTitle|const identity=/)
  assert.match(sidebar, /delta-brand-mark/)
  assert.match(sidebar, /logoRow,children:\[\(0,react_jsx_runtime\.jsx\)\(`span`,\{className:`delta-brand-mark`/)
  assert.match(sidebar, /logoRow,[\s\S]*children:\[\(0,react_jsx_runtime\.jsx\)[\s\S]*,!darwinDesktop&&toggle\]/)
  assert.match(sidebar, /delta-collapse-glyph/)
  assert.match(sidebar, /delta-more-glyph/)
  assert.match(sidebar, /sidebar\.panellist\.actions/)
  const conversation = readFileSync(conversationPath, 'utf8')
  assert.doesNotMatch(conversation, /fishHitbox|HeroFish|previewBadge|hero\.preview/)
  assert.match(conversation, /className:HeroShell_module_css_default\.titleGroup,children:title/)
  assert.match(conversation, /HeroShell_module_css_default\.body/)
  const account = readFileSync(accountPath, 'utf8')
  assert.doesNotMatch(account, /id:`contact`|contactUs/)
  assert.match(account, /id:`signin`/)
})

test('desktop UI patch fails closed when an upstream anchor drifts', t => {
  mkdirSync(workRoot, { recursive: true })
  const root = mkdtempSync(join(workRoot, 'desktop-ui-drift-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const sidebarPath = join(root, 'sidebar.js')
  const conversationPath = join(root, 'conversation.js')
  writeFileSync(sidebarPath, '<div>changed upstream sidebar</div>')
  writeFileSync(conversationPath, conversationFixture())
  assert.throws(
    () => applyDeltaDesktopUi({ sidebarBundlePath: sidebarPath, conversationBundlePath: conversationPath }),
    /Unexpected DSH desktop UI source/,
  )
  assert.equal(readFileSync(sidebarPath, 'utf8'), '<div>changed upstream sidebar</div>')
})

test('desktop shell keeps both collapse handles attached and themes the Delta mark', () => {
  const appResources = join(repoRoot, 'apps', 'desktop', 'resources', 'app')
  const styles = readFileSync(join(repoRoot, 'apps/web/src/workspace.css'), 'utf8')
  const preload = readFileSync(join(repoRoot, 'apps/web/src/desktop.mts'), 'utf8')
  const launcher = readFileSync(join(repoRoot, 'apps', 'desktop', 'host', 'DeltaLauncher.cs'), 'utf8')

  assert.match(styles, /\.hHd-Xa_root \.hHd-Xa_toggle[\s\S]*right: calc\(var\(--delta-mark-size\) \/ -2\)/)
  assert.match(styles, /\.delta-collapse \{[\s\S]*transform: translateX\(-50%\)/)
  assert.match(styles, /\.delta-brand-mark \{[\s\S]*background-color: var\(--dsw-alias-state-business-primary/)
  assert.match(styles, /\[data-sidebar-right-toggle\] \{ display: none !important; \}/)
  assert.match(preload, /delta-right-collapse/)
  assert.match(preload, /ResizeObserver\(positionRightCollapse\)/)
  assert.match(preload, /querySelectorAll<HTMLElement>\('\[data-sidebar-right-open\]'\)/)
  assert.match(preload, /observedRightPanel\?\.querySelector<HTMLElement>\('\[data-sidebar-right-toggle\]'\)/)
  assert.match(preload, /attributeFilter: \['data-sidebar-right-open', 'hidden'\]/)
  assert.match(preload, /if \(rightCollapse\.hidden !== hidden\) rightCollapse\.hidden = hidden/)
  assert.match(preload, /if \(settings\.hidden !== settingsHidden\) settings\.hidden = settingsHidden/)
  assert.match(preload, /target\.closest\('\.delta-right-collapse,\.delta-menu'\)/)
  assert.match(launcher, /electron\.exe/)
  assert.match(launcher, /resources", "app\.asar/)
  assert.match(launcher, /if \(desktopLaunch\)[\s\S]*?electronPath[\s\S]*?string nodePath/)
  assert.match(launcher, /foreach \(string arg in args\)/)
})
