# Delta brand assets

English | [中文](README.zh.md)

This optional package provides Delta's mark and wordmark as sidebar slot occupants. Delta's desktop app does not load it, so its sidebar stays focused on navigation. The desktop welcome page, startup splash, and native application icon use the matching assets under `apps/desktop/`.

The package keeps its existing identifier for compatibility with clients that choose to enable these slots. The public slot contract remains available to other plugins.

## Known Limitations and Deferred Work

- This package supplies sidebar mark and wordmark slot content only. The Delta desktop application does not load it; the welcome page and native application icon use separate Delta brand assets.
