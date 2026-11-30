# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

Desktop app in Tauri 2. The interface runs in WebView2 (Chromium) on Windows; Linux and macOS are later. The same interface also runs as a web app on the phone (voice, chat, watching screens and Bora?), opened from a QR code or invite link, without an app store.

## Stack

React + Vite + TypeScript + Tailwind 4, with own components in the "Pôster" style (`app/src/index.css` utilities: janela, barra, btn, abas, campo) and Radix primitives only for behavior (slider, tabs). Design prototypes in `docs/design/` are static HTML/CSS so they can be opened without a build.

## Users

A private group of friends in Brazil, invited by Filippe. They use it in the evening and on weekends: playing different games together with voice, watching a film or series together, and chatting. Not only one game. Most have gaming PCs with dedicated GPUs; some have weaker machines or slower upload.

## Product Purpose

Replace what Discord stopped doing in Brazil since 17/08/2026 (Go Live and video suspended by ANPD): voice rooms plus screen sharing in good quality, with game audio, among friends. Success: the group stops needing Discord for calls and streams, and anyone can start a stream in a few clicks and know beforehand what quality their PC and internet can hold.

## Positioning

The streamer's own GPU encodes the video, so quality is limited only by their hardware and upload, never by a paid tier. Before streaming, the app tests the PC and shows each quality option (720p30 to 4K60) with the upload it uses, the GPU load and the data per hour for each viewer, or the exact reason it is locked.

## Operating Context

- Long sessions with a game or a film running in full screen; the app sits on a second monitor or behind the game.
- Typical group: a handful of people in one room, one or two streaming at a time.
- The server is a VPS in the US East shared with other services; voice latency from Brazil is around 120 to 160 ms (not measured yet).
- Joining is by invite only. There is no public sign-up.
- Signing in again: a passkey (preferred), an optional login and password, or, on the PC, "Entrar pelo navegador" with a short code typed in a browser that is already signed in. A person who loses every way in gets a one-time recovery link from the owner or an admin. The PC app has no passkey: its WebView is not the server's origin.

## Capabilities and Constraints

- Voice rooms, screen/window streaming with game audio, watching by click, room text chat, push-to-talk, per-person volume.
- Quality presets gated by a 15-second GPU and upload test; AV1 when the streamer's GPU encodes it, otherwise H.264.
- No hooks inside games (anti-cheat).
- Unsigned installer at first: friends pass the SmartScreen warning; PCs with Smart App Control on are blocked.
- Code private now, public later; nothing copied from AGPL/GPL projects or from Discord.

## Brand Commitments

- Name: **Stackcall**.
- Interface language: Brazilian Portuguese.
- Voice: middle ground. Menus and settings are clear and direct; light humor only in empty states and notices.
- Visual direction: the "Pôster" design system shared by Filippe's personal projects (see `DESIGN.md`). Light paper with a grid by default, dark as an option; black ink, square corners, no shadows, red only for the main action and "live".

## Evidence on Hand

The app icon exists (`app/src-tauri/icons`). There are no screenshots for marketing, testimonials or public users. Do not invent them.

## Product Principles

1. Quality is honest: never offer an option the PC or connection cannot hold, and always say why.
2. The game comes first: the app stays out of the way during long full-screen sessions.
3. Starting a stream takes a few clicks; advanced settings are optional.
4. Private by default: invite-only, no public discovery.
5. Free of paywalls: every quality the hardware supports is available to everyone.
6. Sign-in never reveals whether an account exists: a wrong login and a wrong password read the same ("Usuário ou senha inválidos."), and repeated tries only say to wait. Closing the passkey prompt is a choice, not an error. A screen that replaces the ways in or ends other sessions says so before the button.
