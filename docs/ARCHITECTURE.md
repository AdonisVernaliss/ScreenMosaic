# Architecture and research record

## Product decision

ScreenMosaic is a browser-first, local-rendered distributed canvas for a small group of nearby screens. The MVP optimizes for a convincing table-top demonstration with three to eight devices, not for a universal display-wall protocol.

The resulting vertical path is deliberately narrow:

1. a controller creates a short-lived room, optionally without joining as a display;
2. nearby browsers join by link, QR code, or six-character code;
3. the controller manually places screen rectangles in a world plane;
4. each browser maps that world back through its own inverse transform and draws only its visible fragment;
5. scene starts are scheduled against server time and rendered locally.

This preserves the central effect even on mixed phones and laptops without an installed app or specialized hardware.

## Relevant precedents

HuddleLamp demonstrated that an overhead depth camera can track ad-hoc displays and hands around a table, creating richly spatial multi-device interaction. It is an important reference for a later external-camera calibration module, but its required physical depth-camera installation is unsuitable as the default browser-only path. [UCL Interaction Centre project page](https://www.ucl.ac.uk/uclic/research-projects/2023/sep/huddlelamp) · [paper PDF](https://nicolaimarquardt.com/research-documents/HuddleLamp_ITS2014.pdf)

WebSockets are a mature browser mechanism for a two-way interactive browser/server session. ScreenMosaic uses Socket.IO on top of that transport to provide reconnect behavior and acknowledgements instead of inventing a custom wire protocol. [MDN WebSocket API](https://developer.mozilla.org/en-US/docs/Web/API/WebSockets_API) · [Socket.IO documentation](https://socket.io/docs/v4/)

## Option assessment

### Synchronization transport

| Option                 | Assessment                                                                                                                                                           | Decision          |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- |
| Raw WebSocket protocol | Small dependency footprint, but reconnect, acknowledgement, and protocol maintenance belong to this project.                                                         | Rejected for MVP. |
| Socket.IO server relay | Mature fallback transport, acknowledged events, rooms, reconnecting clients, and a straightforward single-process deployment.                                        | Chosen.           |
| WebRTC mesh            | Useful for direct media/data transfer, but session negotiation, NAT traversal, and mesh growth add complexity without improving the state-plus-time rendering model. | Deferred.         |
| Server-streamed video  | Can hide differing local renderers, but consumes bandwidth, adds latency, scales poorly, and violates the local-scene requirement.                                   | Rejected.         |

The server carries only room state and image data. It schedules a start 850 ms in the future. Clients take four clock probes, select the lowest-round-trip sample, estimate `serverNow - midpoint(localRoundTrip)`, and gently blend later estimates. A frame’s scene time is `Date.now() + offset - startedAt`.

This is an NTP-style approximation, not a claim of perfect clock discipline. The visible result is resilient to different frame rates because all screens evaluate the same time function locally.

### Physical calibration

| Method                      | Strength                                                                                                                                | MVP disposition                                           |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| Manual placement            | Works with any modern browser, arbitrary device sizes, and no permissions; honest about what is measured.                               | Chosen.                                                   |
| Row/grid placement          | Near-zero effort but assumes a regular arrangement.                                                                                     | Implemented as a starting layout, not called calibration. |
| QR markers                  | Good for device identity and an external camera; QR alone cannot measure relative pose.                                                 | QR is used only for joining.                              |
| External photo/depth camera | Can infer positions and rotation, as shown by HuddleLamp, but needs hardware, image processing, lighting tolerance, and a camera setup. | Extension point.                                          |
| Cameras on the screens      | Awkward field of view for a table and each request requires consent; a shared pose remains difficult.                                   | Deferred.                                                 |
| Shared touch trajectory     | Attractive where touch surfaces overlap physically, but does not generalize to gaps, laptops, or non-touch displays.                    | Research candidate.                                       |
| Accelerometer/gyroscope     | Can help determine orientation but drifts for position and needs a permission interaction in some browsers.                             | Not used as a pose source.                                |
| Acoustic/time ranging       | Potentially useful for distance but susceptible to device hardware, reflections, and room noise.                                        | Research candidate.                                       |
| Hybrid                      | An external camera plus manual confirmation offers the most promising automatic future path.                                            | Designed around replaceable layout updates.               |

The editor writes plain `TileLayout` records. A later estimator only needs to submit those same records after confidence checks; it does not need to replace rendering or room synchronization.

## Coordinate model

Each tile describes the position of its local top-left corner in world pixels:

```text
TileLayout = { x, y, width, height, rotation }
world = (x, y) + rotate(local, rotation)
local = rotate(world - (x, y), -rotation)
```

All tiles can have different width, height, orientation, spacing, and rotation. Rotated corners determine the world bounds. The Canvas on each device first rotates by `-rotation`, then translates by `(-x, -y)`, leaving the canvas clip as that device’s physical viewport. This is why the same draw call crosses screens without sending a screen-specific bitmap.

`src/shared/geometry.test.ts` covers the forward transform, inverse transform, rotated bounds, and image aspect-fit calculation. The display sends viewport updates on resize/orientation changes; its tile keeps its location and rotation while adopting the new dimensions.

## Runtime model

```text
React controller                    Express + Socket.IO                 display browser
----------------                    -------------------                 ---------------
create / join     ────────────────> validates schema, creates room
layout / scene    ────────────────> owner-token check, rate limit
                                    room state broadcast ─────────────> updates geometry
time ping         ────────────────> server timestamp ─────────────────> clock estimate
                                                                            local Canvas frame
```

The room is intentionally in memory. It keeps only display metadata, a selected scene, an optional image data URL, and opaque socket association. It is removed after 15 minutes with no connected screens or after eight hours from creation.

Each browser also keeps its most recent six-character room code locally so returning to the root address can rejoin the active room. This is convenience state only: the code is an invitation, not authority, and the controller token remains in `sessionStorage`. An explicit **Leave** action removes the remembered code. A controller that starts without a screen reconnects using its owner token and remains controller-only.

## Mobile browser constraints

- The current core does not need camera, motion, or orientation-lock APIs. It reads viewport dimensions and adapts after resize.
- Full-screen must come from a user activation, and coverage is not identical across common browsers. It is an optional display button rather than a precondition. [MDN Fullscreen API](https://developer.mozilla.org/en-US/docs/Web/API/Fullscreen_API)
- Orientation locking has limited availability, particularly in browser contexts, so the app treats rotation as a layout update rather than trying to force a device orientation. [MDN ScreenOrientation lock](https://developer.mozilla.org/en-US/docs/Web/API/ScreenOrientation/lock)
- Camera access is a secure-context feature that needs user permission. It is purposefully absent from the implemented calibration flow; any camera-assisted extension needs HTTPS and a consent screen. [MDN getUserMedia](https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getUserMedia)
- Motion access may require an explicit permission request in browsers that expose `DeviceMotionEvent.requestPermission()`. It is not used as a position signal. [MDN motion permission](https://developer.mozilla.org/en-US/docs/Web/API/DeviceMotionEvent/requestPermission_static)
- Browsers can throttle timers, sockets, and rendering for background tabs. Returning clients reconnect and calculate scene state from the shared timestamp, but a paused page cannot render while paused.

## Security boundaries

### Implemented

- A 256-bit random owner token gates every layout and scene command. It is returned only by room creation and kept in `sessionStorage` of the controller browser.
- Public state intentionally excludes socket IDs and the owner token.
- Zod checks every client payload, including viewport bounds, room-code alphabet, rotations, and image data type/length.
- Per-socket event windows limit create, join, layout, scene, and time-ping burst rates.
- Images are limited to accepted base64 data URLs and 2 MB source file size in the interface; rooms are memory-only and cleaned up.
- Standard response headers remove the Express signature, prevent MIME sniffing, constrain referrer information, and isolate the top-level browsing context.

### Deployment responsibility

The reference server is a single process. Place it behind HTTPS for public access, set a real `VITE_PUBLIC_URL` for invitation QR codes, preserve WebSocket upgrade headers in the proxy, and use a shared room store before horizontally scaling. The owner token is bearer authorization: a controller should not share its browser URL with `mode=controller`, and QR invitations deliberately omit it.

## Deferred work

- Camera-assisted and hybrid automatic layout estimation
- Persisted, opt-in installation layouts
- Multi-process room coordination
- Scene asset storage outside process memory
- Calibration validation overlays and accessibility refinements
