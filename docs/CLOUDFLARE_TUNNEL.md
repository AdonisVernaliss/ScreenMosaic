# Public ScreenMosaic address

Use a named Cloudflare Tunnel to give the installation a stable HTTPS address:

```text
https://mosaic.a-vernalis.com  →  Cloudflare Tunnel  →  http://127.0.0.1:3000
```

Unlike a Quick Tunnel, a named tunnel keeps the same hostname. That makes it suitable for event material and for generating short-lived QR invitations from one canonical origin. The tunnel and certificate are managed by Cloudflare; the ScreenMosaic server still runs on the local host.

## One-time Cloudflare setup

Run these commands on the computer that will host ScreenMosaic. They authenticate a local `cloudflared` installation and create Cloudflare-side resources, so they are intentionally not part of an npm script.

```bash
cloudflared tunnel login
cloudflared tunnel create screenmosaic
cloudflared tunnel route dns screenmosaic mosaic.a-vernalis.com
```

Keep the credentials JSON created by `cloudflared` outside this repository. Add this file to `~/.cloudflared/config.yml`, replacing the two placeholders with the tunnel UUID and the actual local path to its credentials file:

```yaml
tunnel: TUNNEL-UUID
credentials-file: /Users/your-user/.cloudflared/TUNNEL-UUID.json

ingress:
  - hostname: mosaic.a-vernalis.com
    service: http://127.0.0.1:3000
  - service: http_status:404
```

## Run an event

Create a local `.env` file from `.env.example`, then set the public QR origin before building:

```dotenv
VITE_PUBLIC_URL=https://mosaic.a-vernalis.com
PORT=3000
CLIENT_ORIGIN=https://mosaic.a-vernalis.com
```

Start the local application and tunnel in separate terminals:

```bash
npm run build
npm start
```

```bash
cloudflared tunnel run screenmosaic
```

Before sharing the runtime, open `https://mosaic.a-vernalis.com/health` on mobile data and confirm it returns `{"status":"ok"}`. Then create a private room and scan its QR code from a phone. The QR link must begin with `https://mosaic.a-vernalis.com/#invite=`, never `localhost`, `127.0.0.1`, a LAN address, or a temporary `trycloudflare.com` URL. Confirm that the fragment disappears immediately, the phone shows a four-digit confirmation code, and no display state is sent until the controller approves it.

## Stop after the event

Stop `cloudflared tunnel run screenmosaic` and `npm start` with `Ctrl+C`. This stops the public path to the local server while keeping the stable DNS name and tunnel configuration for the next session.
