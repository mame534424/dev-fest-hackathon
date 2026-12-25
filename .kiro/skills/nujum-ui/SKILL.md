---
name: nujum-ui
description: Visual style and interaction rules for the Nujum Electronics Assistant Telegram Mini App (apps/web). Use when building or changing any screen, component, colour, icon, animation or gesture in the web app.
---

# Nujum UI: style reference for the Mini App

Based on the "Shop" style reference (white canvas, pillow-soft cards, pill controls, one violet accent),
adapted to a 360–430px Telegram Mini App that has no product photos, runs in light and dark Telegram
themes, and is read in English and Amharic.

## Brand

- Name: **Nujum Electronics Assistant** (Amharic: ኑጁም ኤሌክትሮኒክስ ረዳት). Short name in the header: **Nujum** with a violet dot.
- "Nujum" means stars. The mark is a large four-point star with a small star and constellation lines on a violet rounded square: `app/components/Logo.tsx`, `app/icon.svg`, `public/brand/`.
- Never stretch, recolour or add effects to the mark.

## Tokens

All tokens live in `app/globals.css`. Components use the Tailwind names, never raw hex values.

| Tailwind name | Light | Dark | Use |
|---|---|---|---|
| `bg` | `#f2f4f5` | `#0f0f12` | Page canvas |
| `section` | `#ffffff` | `#1b1b20` | Cards, inputs, pills, drawer, sheets |
| `surface` | `#f2f4f5` | `#26262c` | Quiet fills inside a card (spec rows, icon tiles, secondary buttons) |
| `fg` | `#0b0b0c` | `#f4f4f6` | Text and icons |
| `hint` | `#787574` | `#9b97a3` | Secondary text, idle icons |
| `line` | `#ebebeb` | `#2b2b32` | Hairlines and input outlines |
| `button` / `accent` | `#5433eb` | `#7a5cff` | The only saturated colour |
| `accent-soft` | violet at 8% | violet at 14% | Selected state backgrounds |
| `bubble` / `bubble-fg` | `#0b0b0c` / white | `#f4f4f6` / `#0b0b0c` | The user's own chat bubbles |

Dark mode: Telegram's `colorScheme` sets `data-theme` on `<html>`; outside Telegram `prefers-color-scheme` decides.
We use our own palette in both modes and tell Telegram our header and background colour, so the brand looks the same for everyone.

Shadows: `shadow-card` (two soft layers, for cards), `shadow-pill` (chips, inputs), `shadow-float` (popovers, drawer, round buttons), `shadow-accent` (violet tinted, only under the violet send/search button).

Radii: `rounded-card` 24px for cards and sheets (the 28px in the original is too heavy on a 360px screen), `rounded-tile` 16px for inner tiles, `rounded-full` for every button, chip, input and bubble-like control.

## Typography

- Inter (Latin) with Noto Sans Ethiopic (Amharic), loaded with `next/font` in `app/layout.tsx`.
- Weights 400, 500, 600 only. No `font-bold`: hierarchy comes from size and tracking.
- Negative tracking only for English (`:lang(en)`): -0.011em body, -0.02em at 18px+, -0.03em at 24px+. Never track Amharic: Ethiopic letters need their spacing.
- Sizes: 11px meta, 12px labels, 13–14px secondary, 15–16px body (inputs are 16px so iOS does not zoom), 18px card price, 22–26px screen titles. Never below 11px.

## Colour rules

- Violet is for the primary action (send, search, open post), the selected state and the brand. Nothing else.
- Status colours are allowed only as small signals the honesty rules need: the freshness badge (emerald, amber, rose) and "no longer available". Keep them small: a dot plus short text on a quiet fill.
- No gradients on surfaces. The one exception is the soft violet glow behind the logo on the welcome screen.

## Components

- **Cards:** `bg-section rounded-card shadow-card`, no border, 16px padding. A 44px category icon tile (`bg-surface rounded-tile`) stands in for the product photo we do not have.
- **Pills and chips:** `rounded-full`, white, hairline border, `shadow-pill`. Selected: `bg-fg text-bg` (ink) or `bg-accent-soft text-accent`.
- **Search and composer:** a white pill input with a 40–44px round violet submit button inside it on the right, with `shadow-accent`.
- **Dropdown:** `app/components/Dropdown.tsx`. A pill trigger with a chevron that opens a floating panel (`rounded-[20px] shadow-float`) with a check on the selected option. Works with tap, arrow keys, Enter and Escape, and closes on outside tap. Never use a native `<select>`.
- **Bottom sheet:** slides up, has a drag handle, closes on drag-down, the overlay, Escape and Telegram's back button.
- **Drawer (chat history):** slides in from the left like ChatGPT and Gemini, 85% width, max 340px. Contains "New chat" and the list of past chats. Closes on swipe left, the overlay and the back button.

## Touch and Telegram rules

- Every tap target is at least 40px (44px preferred).
- Call `disableVerticalSwipes()` so scrolling the chat does not close the Mini App.
- Swipes: on Chat, swipe right opens history and swipe left goes to Browse; on Browse, swipe right goes back to Chat. Ignore gestures that start in inputs, in horizontal scrollers or in anything marked `data-no-swipe`.
- Keyboard: the app follows `visualViewport` height. When the keyboard opens, the thread jumps to the last message and the tab switcher hides, so the input and the latest reply stay in view.
- Haptics (`tapFeedback`) on send and on selection changes.
- Respect `prefers-reduced-motion`: no floating or sliding, only instant changes.

## Motion

- 180–320ms, `cubic-bezier(.2,.8,.2,1)`. Messages fade up 6px when they arrive, popovers scale from 0.96, sheets and drawers slide.
- The welcome screen has slides that explain what the assistant does. They change by themselves every 4 seconds, can be swiped, and have dots.

## Do not

- Do not add a second accent colour, bold weights, sharp corners or bordered cards.
- Do not show facts the API did not send. Missing facts stay "Not stated" (see `agent.md`).
- Do not use hover-only affordances: this is a touch app.
