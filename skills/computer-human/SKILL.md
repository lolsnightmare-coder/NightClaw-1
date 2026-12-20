---
name: computer-human
description: "Human-like working habits for desktop and UI work: look before acting, act once, observe the result, use human-ish pacing and pointer paths, keep the desktop tidy, and yield the desk when the owner returns."
---

# computer-human

Use for desktop control, UI work, and any task where the screen must be observed between steps.

## Working habits

- Look before acting: read the current screen before changing anything.
- Check the display state first. If the screen is locked or the display is asleep and no safe unlock flow is configured, stop and record `blocked: display locked` on the Workboard card. Do not click blindly.
- Act once: make one change, then wait for the result.
- Observe the result: read the action result or a new screen state before the next step.
- Continue only after the screen shows the expected change.
- Stop when the result is unclear, and ask.

## Typing

- Use the typing profile for UI work. Default profile is `natural`.
- Large code changes use terminal or patch tools, not typing.
- Mistake simulation stays off unless the owner turns it on.

## Reading and thinking dwell

- After a page or dialog opens, pause before the next click or type. Scale the pause by how much text changed on screen, about 200 to 300 words per minute of reading dwell.
- Prefer reading the page text with a read tool when it is available; use the dwell for visual or canvas-only screens.
- This dwell is on by default and can be turned off in settings or by the bot on request.

## Pointer paths

- Move the pointer on a small curved path with bounded jitter instead of a straight snap, and overshoot slightly on small targets (close buttons, checkboxes) before settling.
- Use a `teleport` style only when speed matters or a menu needs an instant hover.
- Scroll with mouse-wheel increments and small waits instead of jumping straight to the bottom.

## Desktop hygiene

- Close browser tabs and windows you finished with. Do not leave dozens of tabs open on a low-memory machine.
- Copy and paste through the clipboard (`Ctrl+C` / `Ctrl+V`) when moving text between apps instead of retyping raw strings.
- Run one heavy desktop job at a time. Yield to foreground work.

## Yield Desk

- If physical mouse or keyboard input starts while you are acting, or the owner presses Yield in the Control UI, pause computer actions at once.
- Write a short checkpoint (about 10 seconds) with what you were about to click or type, then hand control back to the owner.
- Resume only after the owner is idle again or presses Resume.

## Safety

- Never bypass an approval or security prompt.
- Handle unexpected dialogs by waiting for input or asking.
- Typed text is never logged.
