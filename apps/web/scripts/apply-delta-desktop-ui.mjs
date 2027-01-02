import { readFileSync, renameSync, writeFileSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'

function replaceExact(source, before, after, label, count = 1) {
  const parts = source.split(before)
  if (parts.length - 1 !== count) {
    throw new Error(`Unexpected DSH desktop UI source: ${label}`)
  }
  return parts.join(after)
}

function replaceFile(path, contents) {
  const temporary = join(dirname(path), `.${process.pid}.${path.split(/[\\/]/).at(-1)}.tmp`)
  try {
    writeFileSync(temporary, contents, { flag: 'wx' })
    renameSync(temporary, path)
  } catch (error) {
    rmSync(temporary, { force: true })
    throw error
  }
}

/**
 * Replace the upstream sidebar and hero surfaces with Delta equivalents at packaging time.
 * Replacements fail closed on any upstream drift instead of hiding old elements with CSS.
 */
export function applyDeltaDesktopUi({ sidebarBundlePath, conversationBundlePath, accountBundlePath }) {
  if (typeof sidebarBundlePath !== 'string' || typeof conversationBundlePath !== 'string') {
    throw new TypeError('Delta desktop UI bundle paths are required')
  }
  const fishLogo = '(0,react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives_client.FishLogo,{size:24})'
  const deltaBrandMark = '(0,react_jsx_runtime.jsx)(`span`,{className:`delta-brand-mark`,"aria-hidden":`true`})'
  let sidebar = replaceExact(readFileSync(sidebarBundlePath, 'utf8'), fishLogo, deltaBrandMark, 'sidebar brand mark', 3)
  sidebar = replaceExact(
    sidebar,
    '(0,react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives_client.IconPanelLeftOutlineRegular,{className:SidebarRoot_module_css_default.panelIcon,size:wide||windowsTitlebar?16:18})',
    '(0,react_jsx_runtime.jsx)(`span`,{className:clsx(SidebarRoot_module_css_default.panelIcon,`delta-collapse-glyph`),"aria-hidden":`true`})',
    'sidebar collapse control',
  )
  const brandStart = sidebar.indexOf('wide&&(()=>{const identity=')
  const brandEndMarker = '})(),!darwinDesktop&&toggle]'
  const brandEnd = sidebar.indexOf(brandEndMarker, brandStart + 1)
  if (brandStart < 0 || brandEnd < 0
    || sidebar.indexOf('wide&&(()=>{const identity=', brandStart + 1) >= 0
    || sidebar.indexOf(brandEndMarker, brandEnd + brandEndMarker.length) >= 0) {
    throw new Error('Unexpected DSH desktop UI source: sidebar expanded brand')
  }
  sidebar = `${sidebar.slice(0, brandStart)}${deltaBrandMark},!darwinDesktop&&toggle]${sidebar.slice(brandEnd + brandEndMarker.length)}`
  sidebar = replaceExact(
    sidebar,
    ',(0,react_jsx_runtime.jsx)(`span`,{className:SidebarRoot_module_css_default.scrollFade,"aria-hidden":`true`})',
    '',
    'sidebar scroll fade',
  )
  const menuStart = 'setOpen(value=>!value)},children:['
  const menuEnd = ']})}),children:renderSlot(`sidebar.panellist.actions`'
  const menuChildren = 'children:[(0,0,react_jsx_runtime.jsx)(`span`,{className:`delta-more-glyph`,"aria-hidden":`true`})'
  const menuStartIndex = sidebar.indexOf(menuStart)
  if (menuStartIndex < 0 || sidebar.indexOf(menuStart, menuStartIndex + menuStart.length) >= 0) {
    throw new Error('Unexpected DSH desktop UI source: sidebar more menu start')
  }
  const menuEndIndex = sidebar.indexOf(menuEnd, menuStartIndex)
  if (menuEndIndex < 0 || sidebar.indexOf(menuEnd, menuEndIndex + menuEnd.length) >= 0) {
    throw new Error('Unexpected DSH desktop UI source: sidebar more menu end')
  }
  const childrenStart = menuStartIndex + 'setOpen(value=>!value)},'.length
  sidebar = `${sidebar.slice(0, childrenStart)}${menuChildren}${sidebar.slice(menuEndIndex)}`

  let conversation = readFileSync(conversationBundlePath, 'utf8')
  const heroStart = conversation.indexOf('(0,react_jsx_runtime.jsx)(`span`,{className:HeroShell_module_css_default.fishHitbox')
  const bodyMarker = ']}),(0,react_jsx_runtime.jsx)(`div`,{className:HeroShell_module_css_default.body})'
  const heroEnd = conversation.indexOf(bodyMarker, heroStart + 1)
  if (heroStart < 0 || heroEnd < 0 || conversation.indexOf(bodyMarker, heroEnd + bodyMarker.length) >= 0) {
    throw new Error('Unexpected DSH desktop UI source: conversation hero brand')
  }
  const heroReplacement = '(0,react_jsx_runtime.jsx)(`span`,{className:HeroShell_module_css_default.titleGroup,children:title})'
  conversation = `${conversation.slice(0, heroStart)}${heroReplacement}${conversation.slice(heroEnd)}`

  replaceFile(sidebarBundlePath, sidebar)
  replaceFile(conversationBundlePath, conversation)

  if (accountBundlePath !== undefined) {
    const contactItem = ',{id:`contact`,label:t(`contactUs`),icon:(0,react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives_client.IconPaperPlaneOutlineRegular,{size:14})}'
    let account = replaceExact(readFileSync(accountBundlePath, 'utf8'), contactItem, '', 'account menu contact item')
    replaceFile(accountBundlePath, account)
  }
}
