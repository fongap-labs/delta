# Delta 品牌生成资源

`packages/client/ui-theme/brand/delta-logo-source.png` 是唯一品牌图形源（512×512 RGBA，主色 `#005A9C`、前景 `#FFFFFF`）。运行 `pnpm run design:generate` 可重新生成本目录的 `delta-logo-256x256.png`、`delta-logo-512x512.png`、多尺寸 `delta.ico`、`tray-template.png`，以及桌面应用图标、Windows 托盘图标和 Web/PWA 图标；请勿手工编辑生成文件。标准、单色、浅色、深色与反色变体位于 `packages/client/ui-theme/generated/brand/`。

本目录不包含启动画面素材；应用启动使用静态引导页，不播放启动动画或过渡。
