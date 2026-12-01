---
description: "Delta 侧边栏外壳：新建会话、面板导航、折叠控件与底部固定的设置入口。"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-sidebar

[English](README.md) | 中文

## 概述

Delta 侧边栏支持新建会话、切换面板、折叠为 56px 图标栏、浏览 Workspace 与 Session，以及打开固定在底部的设置入口。它会隐藏空闲滚动条，避免列表行发生位移。新建会话优先使用明确选中的 Workspace，其次使用当前 Session 所属 Workspace，再其次使用最近活跃的 Workspace；都不存在时打开空白的新会话页面。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

侧边栏是 Delta 的导航外壳：用户可新建会话、切换面板、折叠导航并打开设置。功能插件填充它的席位——ui-workspace 填充 `sidebar.workspaces`，ui-settings 在 `sidebar.settings` 注册触发行与设置面板。Delta 桌面组合不在侧栏渲染品牌标记或名称；可选公共品牌插槽仍保留给兼容的宿主使用。

宽度低于 768px 且没有原生 Windows 顶栏时，侧边栏在框架抽屉内保留展开内容。抽屉首先聚焦收起按钮，并限制键盘焦点范围，支持 Escape 和点击蒙层关闭，并在没有上层弹窗时将焦点还给打开它的控件。打开的抽屉切换为收起图标栏时，仍在展开内容中的焦点会在该内容卸载前转交给图标栏开关。收起的图标栏变为隐藏抽屉时，侧栏将自身焦点转交给顶部展开按钮，保留其他区域和上层弹窗的焦点。这也包括由原侧栏控件的 `aria-controls` 标识的全局菜单中的焦点。关闭的抽屉切回图标栏时，立即使用紧凑布局，不播放交叉淡入淡出。开关的提示气泡在抽屉外渲染。打开抽屉不改变会话宽度。

### 新建会话

侧边栏完全隐藏时，Web 的标题栏只显示展开侧边栏按钮。挂载该标题栏插槽的桌面宿主还会保留新建会话按钮；带有原生标题栏的 Windows 客户端则在原生标题栏中保留该按钮。

新建会话优先使用作用域操作明确指定的 Workspace，否则使用当前 Session 所属 Workspace，再否则使用最近活跃 Workspace；都不存在时打开空白的新会话页面。展开态按钮会在键盘聚焦时显示当前快捷键，并在支持悬停的设备上于悬停时显示。空间较窄时，图标和文字会在快捷键前淡出；CSS 为快捷键预留宽度，无需测量按钮。纯图标控件保留带平台键位的提示，包括侧栏隐藏时常驻的 macOS 标题栏控件。控件均提供 `aria-keyshortcuts`。访问快照不含 `session/create` 时，侧栏和窗口标题栏都不显示新建会话控件；每次新建请求仍由 Host 判定。

### 全局面板入口

插件在 root 作用域的 `sidebar.panellist` list 中注册图标组件，提供 `id`、可选 `order`，以及字符串或 locale-aware 的 `label`。同一个 id 寻址布局中 root 作用域 `main` keyed slot 的组件；选择不存在的主面板条目会抛错，并保留当前选中态。标签提供普通可见文字、无障碍名称和折叠提示。展开态面板行至少高 42px，间距为 4px；折叠窄栏控件保持 36px 高和 12px 间距。每一行通过 `usePanelInfo` 读取自己的选中态；DOM 焦点移到搜索框或目录选择器时，显示的面板及其列表项选中态不变。没有面板注册项时，列表及其间距均不渲染。产品随附的组合不注册示例面板。

面板还可以用相同 `id` 在 root 作用域的 `sidebar.panellist.trailing` list 中注册不可交互的行内内容，例如数量。它接收 `wide` 与 `active`。展开的行把它排在标题之后，没有内容的行保留完整的标题宽度。在支持悬停的设备上，内容停在行尾、取消固定操作所在的位置，行被悬停或获得键盘焦点时让位给该操作，与会话行的时间让位给行内操作的方式相同；在触屏设备上取消固定操作始终显示，内容留在它之前。收起的窄栏在图标右上角显示它。它渲染在行按钮内，因此不能包含可交互元素；它的文字成为按钮的无障碍描述，因此装饰性的部分必须设为 `aria-hidden`。

root 作用域的 `sidebar.panellist.actions` list 有注册项时，导航区域的面板行之后显示面板行样式的**更多**按钮；收起的窄栏以提示框显示其名称。它打开的菜单以该 list 的注册项为菜单行。每个注册项接收 `entries`（按注册顺序的可自定义面板，含 `id`、`label`、`pinned` 与 `active`；不含插件管理）、选中面板的 `onOpen(id)`、`onPinnedChange(id, pinned)`，以及关闭菜单的 `onDismiss()`。侧边栏在内存中保存所有会话共用的已收起面板 id 列表；插件管理入口始终显示。更多按钮显示时，展开态中除插件管理外的面板行在悬停或键盘聚焦时显示取消固定操作；不支持悬停的设备始终显示该操作。图标默认颜色与会话置顶标记一致，提示为“从左侧栏取消固定”。侧栏和更多菜单入口遵循相同的注册排序，不按固定时间重排。默认更多菜单在插件浏览和创建之前仅列出未固定的面板；打开面板不会将其固定，独立的固定图标则将该行放回侧边栏并关闭菜单。插件重新加载时选择重置，不读取旧 localStorage 值。收起只隐藏导航行，且仅在更多按钮显示时生效；`sidebar.panellist.actions` 没有注册项时，所有已注册的面板行重新显示。主面板、其注册和当前选中态不变。未注册面板的 id 保留在内存列表中，直到插件重新加载。

### 折叠行为

侧栏及会话头部的开关从命令目录读取当前有效快捷键，用于悬停、键盘聚焦提示和 `aria-keyshortcuts`。未绑定的命令只显示操作名称。

侧栏收起时，顶部展开按钮承载可选、不可交互的 `sidebar.toggle.badge` slot。占用方提供状态和提示内容，不增加操作，也不改变按钮的导航行为。

root 作用域的 `sidebar.session.action` 是包裹新建会话行内容的 HOC 层：占用方以 `children` 收到该行的 Tooltip 与按钮，再把它们（可再包裹）连同自己的控件一起返回，因此无需新增包裹元素即可装饰该行。占用方只收到 `wide`；不添加任何内容时必须原样返回 `children`。展开态下这些控件与新建会话按钮同处一行，按钮占据剩余宽度；收起态下它们纵向排在新建会话图标下方。该行只在新建会话按钮渲染时渲染，各占用方仍自行检查访问权限。

展开内容跟随框架的列宽及其过渡。实时收起时，内容固定在展开宽度淡出，上方控件共用同一段透明度渐变，并向左平移进入 56px 轨道，由布局的栏滑动结束整段动画。页面初始即为收起状态时会静态渲染轨道；减少动态效果模式会禁用两段过渡。固定在底部的 `sidebar.settings` 控件共用相同的透明度渐变时序，但不发生横向位移。

在 Windows Electron 中，`html[data-windows-titlebar]` 将两种状态下的侧栏开关固定在顶栏左上角。收起时，新建会话按钮位于侧栏开关与 Desktop 菜单之间。侧栏在收起态将根元素的 `--delta-windows-menu-start` 设为 84px；Desktop preload 使用它将菜单放在新建会话之后，展开态默认为 48px。顶栏图标按钮采用紧凑控件圆角的 28px 控件，图标为居中 16px，并从窗口拖拽区域中排除。侧栏开关与新建会话的悬停提示在顶栏下方展开，Desktop 菜单文字不会盖住它们；占用 `sidebar.toggle.badge` 的控件自行决定气泡展开方向。

### macOS 桌面

在 `html[data-platform='darwin']`（仅由桌面 preload 设置）下，展开的侧边栏列顶部有一条 52px 的顶部条，用于避开 hiddenInset 红绿灯并承载收起按钮。顶部条与下方标题行均标记为 `data-window-drag`，每行自身的区域都可拖动窗口（唯一的 darwin drag 规则由 ui-web base.css 声明）。收起时整列隐藏而非保留图标栏。本包向框架的 `shell.leading` 窗口 chrome 席位（ui-layout）注册 `HeaderLeadingControls`，仅在侧栏隐藏时于红绿灯旁显示展开侧栏和新建会话按钮。[Desktop 参考](../../../apps/desktop/README.zh.md)负责窗口集成。

### 滚动条

栏内的滚动条是一种指针可供性：只要指针不在栏内，外壳就把滚动条间接层重新绑定为 `transparent`，因此没人指向的列表不会带着滚动条。指针离开后，滑块先保留 500ms，再在 200ms 内线性淡出；淡出结束前指针返回会立即重新显示滑块，减弱动态效果时保留延迟但不淡出。是否在栏内按栏的矩形范围判定，对每次到达该栏的指针移动都会判定，因此指针位于固定定位的设置面板或栏外的 portal 菜单上时，同样算作在栏外。避免行位移的空间预留属于滚动区域本身（ui-workspace），所以显示滑块不会引起重排。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

外壳是纯组合：`SidebarRootComponentProps` 组合布局 owner share、全局 `useSessions` 与 `useWorkspaces` 钩子、`sidebar.workspaces` 与 `sidebar.settings` 子 slot，以及注入的导航回调。Delta 组合不渲染可选的 `sidebar.brand.mark` 或 `sidebar.brand.name` 插槽。侧边栏声明 `sidebar.panel.icon` Component Factory，由它拥有 `sidebar.panellist` list，并声明 `sidebar.panel.trailing` Component Factory，由它拥有 `sidebar.panellist.trailing` list；面板行和更多菜单通过前者渲染面板注册的图标，面板行通过后者渲染行尾内容。面板元数据由列表注册和 locale 变化派生；选中态属于布局存储。

展开态导航的左右外距为 8px，悬停与选中底色在两侧各内缩 3px，前置单元宽 16px，与标签间隔 6px。新会话内容居中，所在行保留 4px 左右外边距及 6px 底部外边距。导航额外保留滚动区外的 4px 与滚动区内、随内容滚走的 8px 间距。仅 macOS 非全屏、侧栏展开时，顶部开关向右偏移 4px，并在整个淡出期间保持该偏移。折叠态尺寸独立保留。

展开态的面板导航与 `sidebar.workspaces` 区块共用一个仅纵向滚动的视口，位于固定的新建会话控件下方；底部操作与设置位于视口之外。横向溢出被裁切，工具栏边缘偏移不会产生横向滚动条。视口隐藏自身滚动条，只负责把导航滚走：区块最高为一个视口，在自己的滚动容器中滚动列表行，并由该容器绘制唯一可见的滚动条；区块放得下时，视口没有可滚动的距离。展开时视口带有 `data-sidebar-scrollport`，这是供测试和集成方定位的稳定标记。外壳负责底部渐隐。

向下滚动时先把导航滚走，再滚动区块；向上滚动时先让区块回到顶部，导航再重新出现。如果一次滚轮或触控板手势的第一个事件需要移动视口，或者手势从区块滚动容器之外开始，JavaScript 会在整次手势（包括惯性）结束前一直把滚动量分配给两者，因此一次手势可以越过边界；间隔不足 100ms 的滚轮事件视为同一次手势。区块滚动容器能独自处理的手势保持浏览器原生滚动；不可取消的原生手势到达区块滚动容器顶部时，剩余距离交给视口。已被其他监听器取消的事件、双指缩放（Ctrl）事件以及以横向为主的滚轮事件保持浏览器原生滚动。视口内的内容不得自带纵向滚动，除非它自己取消这些滚轮事件。区块通过 `sidebar.workspaces` 获得这项能力：每次渲染都会提供 `hookContext.useSectionScroller`，同一个侧边栏中，占用者调用 `useSectionScroller()` 始终得到同一个 `{ bindScrollerRef }` 对象。未绑定滚动容器的占用者保持原生滚动。视口外层的区域是高度与视口相同的尺寸容器，视口本身是滚动状态容器，因此区块的滚动容器可以在视口滚到底之前拒绝原生滚动。

原生拖拽期间滚轮滚动并不可靠，WebKit 和 Firefox 也不会自动滚动区块滚动容器，因此侧栏在拖拽期间自行滚动；在 Chromium 中，它与原生拖拽自动滚动叠加。当拖拽指针位于区块滚动容器可见部分（若未绑定滚动容器，则为视口）顶部或底部边缘 48px 以内时，二者按与滚轮滚动相同的顺序滚动，速度最高为每秒 1000px；越靠近边缘速度越快（线性增加），越过边缘后保持最大值。遇到 `drop`、`dragend`、移出视口的 `dragleave`，或 600ms 内没有 `dragover` 时，滚动停止。

侧边栏根节点向 `sidebar.workspaces` 与 `sidebar.settings` 提供可继承的 CSS 属性：`--delta-sidebar-inline-padding: 8px`、`--delta-sidebar-row-padding: 12px`、`--delta-sidebar-label-gap: 6px` 和 `--delta-sidebar-paint-inset: 3px`。占用者使用这些值对齐展开态行；独立组合必须在祖先节点提供这些值。底色内缩不移动内容：行从左右内边距中减去该内缩值，并以等宽透明边框承载内缩。展开态视口隐藏自身滚动条；其尾部网格列使导航和区块与侧栏边缘保持 8px，区块的滚动容器把滚动条放在距该边缘 2px 处。

### slot 纪律

声明感知的 `slots.inject()` 让替换包无论先于还是后于侧边栏激活都能生效。页脚承载 `sidebar.settings` 席位：侧边栏只渲染固定在底部的布局 slot，并共享其栏状态（`wide`）。`/client` 导出接口只包含插件主体（`apply`/`inject`）及约定类型；SidebarRoot、行组件与树派生仍由 slot 注册封装在包内。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

以下页面覆盖填充外壳席位的各个界面与组合模型。

- [ui-workspace](../ui-workspace/README.zh.md)——渲染到 `sidebar.workspaces` 的 Workspace 与 Session 浏览器。
- [ui-settings](../ui-settings/README.zh.md)——在 `sidebar.settings` 注册触发行与设置面板的设置领域底座。
- [ui-layout](../ui-layout/README.zh.md)——折叠所使用轨道与栏状态的布局 owner。
- [ui-theme](../ui-theme/README.zh.md)——外壳所重新绑定的滚动条 token 间接层。

-----

<a id="model-experience"></a>
## 模型体验

无。该包是浏览器端 UI 插件层，不注册任何面向模型的内容。

#### KV Cache 影响

无；该包既不组装也不发送提供方请求。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>


这些限制定义外壳拥有什么、其占位方拥有什么；它们是当前包约束。

- **Session 状态点渲染由 ui-workspace 持有**：本外壳没有可用的 done/error 通知数据源。
- **Workspace 浏览行为由组合持有**：分组、排序、搜索与行状态都属于 ui-workspace，不属于此外壳。
- **只有滚轮和触控板输入能在一次手势中越过导航边界**：触摸拖动保持浏览器原生的嵌套滚动，在视口滚到底时停止；不支持滚动状态容器查询的浏览器会先滚动区块。由 JavaScript 分配的滚轮步进在主线程执行，没有平滑滚动动画，也没有越界回弹。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
