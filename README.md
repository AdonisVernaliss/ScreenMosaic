# ScreenMosaic

> Turn any group of nearby screens into one shared display.

ScreenMosaic is an installation-free web app that turns phones, tablets, laptops, and browser windows into pieces of one visual surface. A controller arranges the physical screens; every browser then renders the matching part of the same world locally.

![Demo slot](docs/demo-placeholder.svg)

The vertical slice is real: create a session, scan its QR code or enter its six-character code on other devices, calibrate the layout, and run a scene. Moving Object, Scanner, and Image scenes are rendered independently on every screen from shared state and a server-time start marker—there is no streamed video.

## Features

- QR-link and six-character session joining
- Stable per-browser screen identity, predictable reconnects, and return-to-room state
- Owner-only controller commands; a room code does not grant control
- Controller-only room creation: the device that creates a session can stay out of the mosaic
- Controller-side removal of an active screen, which returns that device to its start page
- Visual manual calibration with zoom, pan, screen focus, dragging, numeric positions, 90° rotation, row, and grid starting layouts
- A controller-side **Find** control that shows the selected screen's name on the physical device
- Arbitrary screen sizes, gaps, overlap, and rotation in one world-coordinate system
- Locally rendered Moving Object, Scanner, and split Image scenes
- Four-sample, low-latency clock-offset estimate and a coordinated future start
- Responsive display mode with persistent full-screen, hide-controls, and leave controls
- Input validation, event-rate limits, in-memory image size limits, and automatic idle-room cleanup

## Quick start

Requirements: Node.js 20.19 or newer and a recent desktop or mobile browser.

```bash
npm install
npm run dev
```

Vite prints a `Network` address such as `http://192.168.1.20:5173`. Open that address on every device connected to the same local network. Do not use `localhost` or `127.0.0.1` on a phone: on that phone they mean the phone itself.

For a production build:

```bash
npm run build
npm start
```

`npm start` serves the built client and signalling server on port `3000` by default. Copy `.env.example` to `.env` only when setting a public QR origin or deployment options.

For a stable public QR address, use the named Cloudflare Tunnel guide for
[`mosaic.a-vernalis.com`](docs/CLOUDFLARE_TUNNEL.md). It forwards HTTPS and
WebSockets to the local production server while keeping the same hostname between events.

## Three-screen demonstration

1. Start the app from a computer on the same Wi-Fi network as three devices.
2. On the first device, select **Create controller room**. Leave **Use this device as a screen** off when it is only the controller; it can still show the QR code, choose scenes, and arrange every other display.
3. On each additional device, scan the code or open the network URL and enter the six-character room code. They open directly in display mode.
4. Place the devices on the table. In the controller’s **Place the real screens** editor, select a screen, zoom or pan the map, then drag tiles and adjust rotation until they match the physical arrangement. Use **Find** to light up a particular phone; **Remove** returns a device to its start page. **Arrange row** and **Arrange grid** are only starting points.
5. Select **Moving object**, then **Start scene**. The glow moves through the calculated world and crosses the physical screen boundaries.
6. Try **Scanner**, then choose a PNG, JPEG, or WebP image (up to 2 MB) for **Image**. Every screen receives only a cropped view at render time.

If a display temporarily disconnects, the room continues. Reopening the same browser reconnects its saved screen identity rather than adding a duplicate; returning to the root address also resumes its latest room while it remains available. **Leave** clears that local return target.

## Architecture

```text
controller browser ─┐
display browser ────┼── Socket.IO signalling server ── in-memory room state
display browser ────┘             │
        │                          └── validates owner commands, fans out state
        └── Canvas renders the screen's inverse-transformed world viewport
```

The server distributes small state changes—layout, scene metadata, image data, and scheduled start time. Each client estimates its offset from the server clock, then computes animation state locally with `requestAnimationFrame`. `src/shared/geometry.ts` is the single source of truth for local/world transformations and rotated world bounds.

Read [the architecture and research decision record](docs/ARCHITECTURE.md) for rejected approaches, coordinate math, and known platform boundaries.

## Browser and network notes

The core path uses WebSockets, Canvas, local storage, and full-window layout, so it works on current Safari on iOS, Chrome on Android, and current desktop Chromium, Firefox, and Safari releases. Full-screen is optional: it must be requested from a tap/click and browser support varies. Rotation is measured from the viewport; Screen Orientation locking is not required and is not relied upon.

The current calibration is intentionally manual/semi-manual. It does not request camera, microphone, motion, or location permissions. Camera-based calibration is a future extension and would require HTTPS and an explicit browser prompt; local HTTP is sufficient for the implemented path on a trusted local network.

Backgrounded mobile browsers may pause rendering and networking. When a display returns to the foreground it reconnects and resumes from the shared scene time, but no browser app can promise frame-perfect synchronization across arbitrary devices.

## Security and privacy

- The room’s public code is an invitation, not authorization. A random 256-bit owner token is kept in the creating browser’s session storage and is required for layout and playback changes.
- The local return target stores only the six-character invitation code. It is removed when the browser explicitly leaves the room or when the room has expired; it never contains the owner token.
- Socket payloads are validated with strict schemas; controller requests and clock pings are rate-limited.
- Images stay in the room’s memory only, accept PNG/JPEG/WebP data URLs only, and are limited to 2 MB before encoding. Rooms are not persisted and are removed after 15 minutes empty or 8 hours total age.
- The project executes no user-provided code and uses no `eval`.
- Use HTTPS for any public deployment. A public reverse proxy or tunnel must forward WebSocket upgrades; set `VITE_PUBLIC_URL` to its HTTPS origin so QR links are correct. The included [named Cloudflare Tunnel guide](docs/CLOUDFLARE_TUNNEL.md) uses `mosaic.a-vernalis.com`.

See [Security notes](docs/ARCHITECTURE.md#security-boundaries) for the exact scope.

## Development

```bash
npm run format:check
npm run lint
npm run typecheck
npm test
npm run build
```

`npm test` covers the coordinate transforms and an end-to-end Socket.IO room flow, including owner protection and reconnect identity. The GitHub Actions workflow runs the same checks for pushes and pull requests.

## Project layout

```text
src/client/     React user interface and Canvas renderer
src/server/     Express + Socket.IO room and security boundary
src/shared/     Protocol schemas and world geometry
docs/           Architecture research and operation notes
```

## Roadmap

- Camera-assisted calibration with explicit consent and an external overhead camera option
- A calibration checkerboard and edge-alignment aid
- Persistent, opt-in layouts for named installations
- More scene packages and vector/image asset delivery
- Multi-node signalling with a shared room backend

## Contributing

Contributions are welcome. Please read [CONTRIBUTING.md](CONTRIBUTING.md), keep changes focused, add tests for behavior changes, and run the validation commands above before opening a pull request.

## License

[MIT](LICENSE)
