# Contributing to ScreenMosaic

Thanks for helping improve ScreenMosaic.

## Before you begin

- Open an issue for substantial changes so the behavior and scope are clear.
- Keep pull requests small and focused. Do not mix formatting, refactors, and a behavior change unless they are inseparable.
- Keep the browser path installation-free and avoid new dependencies unless they materially improve the mosaic experience.

## Local workflow

```bash
npm install
npm run dev
```

Run all checks before opening a pull request:

```bash
npm run format:check
npm run lint
npm run typecheck
npm test
npm run build
```

## Engineering expectations

- Keep all socket payloads schema-validated in `src/shared/protocol.ts`.
- Do not expose or log raw controller, screen-session, or invitation tokens.
- Add geometry tests for any change to local/world transforms.
- Preserve the local-rendering model: scenes are state plus time, not a video feed.
- Test the display mode on a narrow viewport whenever changing its interface.
- Update the README and architecture notes when observable behavior or a platform boundary changes.

## Pull requests

Use a concise title that describes user-visible behavior. Include the checks you ran and a short note on how the change was manually verified. By contributing, you agree that your work is licensed under the MIT License.
