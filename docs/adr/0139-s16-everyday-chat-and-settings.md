---
status: implemented
date: 2026-12-16
scope: H16-D06, H16-R01, H16-R02, H16-R04, FR-28, FR-35, NFR-07, NFR-09
---

# Start in chat and reveal settings when they matter

## Owner direction

Make everyday use and setup approachable to people who have never configured an AI assistant. Keep the depth needed by experienced users. The owner cited Brilliant and the simplicity of copying a Bot. The exact artwork, colors and placement are implementation decisions.

## Interaction

- The personal assistant opens on a conversation. The first screen offers an editable message, attachments and examples. Examples never submit a request. A file example opens the chooser or the existing access review. A draft takes priority over examples.
- Keep new chat, search, files, recent conversations and settings directly accessible. Show the decision count only when something is waiting. Open the exact conversation to act. Keep scheduled tasks, the computer, apps, assistants and saved information under Explore. Existing deep links and their access checks remain valid.
- Use plain response modes in the composer. Keep the precise model and effort available in the picker. Unavailable choices need a replacement. Choosing a mode does not send a message. Language and model preferences are local to the device. A storage failure leaves the current page usable.
- Ask for a name and responsibility when creating an assistant. Offer configuration copying from the roster. A proposal still shows effective settings for review and requires an explicit confirmation. Copying never imports messages, private files, memory or credentials.
- Show connected ChatGPT apps first. Put manual service setup, technical details, filters, schedule limits and recovery controls behind disclosure controls. Surface invalid choices and retain the exact permissions and effects on review screens. No changes to execution, spending, account review or computer control follow from this presentation.

## Presentation and evidence

This amends the monochrome and column-width decisions in [ADR 0133](0133-s16-home-and-jit-design-tokens.md) for the chat-first client. The primary action uses indigo. Original illustrations build on the Jit silhouette. The conversation is up to 760 pixels wide. Retain local Inter and Noto Sans Thai, system light and dark appearances, reduced motion and visible keyboard focus. The shared password entry pages use the same action color. Other runtime defaults remain unchanged.

The earlier [Mobbin research](../design/S16-mobbin-research.md) informs the navigation and disclosure patterns. Browser coverage exercises the narrow phone layout, account review, language persistence, drafts, file navigation, assistant copying and app permission review with scripted services. No customer session or paid model call is needed to verify the presentation.
