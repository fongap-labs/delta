---
description: "Sidebar account menu, DeepSeek browser sign-in, sign-out, and the in-app first-run setup."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-settings-account

English | [中文](README.zh.md)

## Summary

This package owns the sidebar account menu, browser authorization, sign-out, account expiry feedback, and the in-app first-run setup. The menu opens Settings and offers sign-in or sign-out. It does not expose DeepSeek account, balance, usage, recharge, or embedded Platform pages.

The sign-in dialog shows a focused retry action. Network troubleshooting appears only when no response is received. Model sign-in-required and expired-session notices use the active application language and do not change the conversation language.

## Use this package

Desktop opens the authorization URL in the system browser and handles the PKCE callback in the Host. A plain Web client preopens a tab from the sign-in gesture, then navigates it when the Host publishes the authorization attempt; cancellation and failures close the tab when possible and retain a copy-link recovery path.

The sidebar launcher shares one avatar load across its signed-in states. When signed out, it renders the Delta tray mark as a mask using the active text color, so both light and dark themes tint it automatically. Hover, keyboard focus, and click open the same account menu. Escape, outside interaction, and action selection close it.

Sign-out checks whether account-token tasks are running. The confirmation explains when those tasks will be interrupted; local credentials are removed before remote revocation proceeds. Failed revocation does not restore the local sign-in.

Account notifications are rendered by [ui-account-notifications](../ui-account-notifications/README.md). Dismiss actions remain available; the obsolete account-page route is not shown because Delta no longer provides that page.

## Desktop onboarding

The Desktop first-run setup is an in-app overlay, not a separate welcome window. It collects optional work purpose and response-detail preferences, saves progress in the local Host settings document, and can resume after restart. It never asks for API keys, account credit, or payment. Completing or skipping setup reveals the existing workspace without creating a demonstration session.

Purpose and process choices update the shared Chat preferences. Setup copy follows the application language; generated content continues to follow the conversation language. The completion marker prevents the overlay from appearing again on that installation.

## Access and privacy

The account stream and sign-in UI mount only while the current Peer may call `account/watch`. Losing access cancels pending account reads, closes an outstanding authorization tab when possible, and clears account and avatar state. A later grant starts from a fresh account snapshot.

Credentials stay in the Host credential provider. Renderer account state contains only the sign-in status, safe profile projection, and attempt progress. Account tokens, API keys, and raw authorization responses do not enter prompts, sessions, or client logs.

## Model experience

Account credentials are used only for DeepSeek authorization and account API requests. They do not change model request prefixes or enter conversation history.

## Known limitations

Browser sign-in requires the Host web server and a browser-accessible callback origin. Non-loopback reverse proxies are not supported by the local callback flow. Account tokens have no refresh flow; users can sign in again after an expired-session notice.