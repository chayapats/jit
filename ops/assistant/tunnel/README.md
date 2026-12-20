# Signed webhook tunnel

The assistant normally shows a private URL for each signed or GitHub source.
For public deliveries, configure a separate HTTPS hostname under a zone you
control. Keep the assistant, sign-in, APIs, feeds and control plane private.

## Install

1. On a trusted administration machine create a dedicated named Cloudflare
   Tunnel. Keep the account certificate there. Install the verified Linux
   cloudflared executable as root at `/opt/jit-webhook-tunnel/bin/cloudflared`.
2. Copy the tunnel-specific JSON to `/etc/jit-webhook-tunnel/tunnel.json`.
   Set the directory to root-only 0700 and both configuration files to
   root-only 0600. Copy `config.yml.example` to `config.yml` there, replacing
   `TUNNEL_UUID` and `HOOKS_HOST` with the tunnel UUID and public hostname.
   Validate with `cloudflared tunnel --config /etc/jit-webhook-tunnel/config.yml ingress validate`.
   Check the exact webhook path and an unrelated path with `ingress rule`.
3. Write the HTTPS origin without a trailing slash to `BASE/webhook-origin`
   as the Jit service user, mode 0600. Use a different hostname from
   `BASE/https-origin`. Restart via the normal update procedure. With
   this file present, Jit serves only the reaction receiver on 127.0.0.1:3017.
   Never configure the tunnel to target the private server on port 3016.
4. Install `jit-webhook-tunnel.service` in `/etc/systemd/system`. Run
   `systemctl daemon-reload` and `systemctl enable --now jit-webhook-tunnel`.
   Check `http://127.0.0.1:20317/ready` locally. Route only the new DNS name
   to this tunnel. Preserve the original Host header, Cloudflare's
   X-Forwarded-Proto, signature headers and raw request body.
5. In the private UI, enable a reaction. Configure the sender with the
   displayed URL and one-time secret. For GitHub choose JSON and SSL
   verification. Subscribe to the selected events only. Check the real delivery
   response, then confirm that a selected event produced one occurrence.
   A ping should return 202 with outcome `pong` and start no work.
   Replays must not add work. Never print delivery headers or bodies in logs.

## Checks and recovery

Public requests to `/`, `/s14/login`, `/s16` and `/api/s16/client/bootstrap`
must not return private content. A missing signature on a valid-shaped POST
must be refused. No browser session is required or accepted.

To close ingress immediately, stop and disable `jit-webhook-tunnel`. Remove
the dedicated DNS route if retiring it. Remove `BASE/webhook-origin` before
the next controlled restart to disable the loopback endpoint and restore
private setup URLs. Remove any unused repository webhook and revoke its source.
The connector, hostname configuration and credentials are host resources
outside controller backups. Restore those separately and verify the destination
before resuming deliveries. Update the pinned executable and restart the
connector independently of the assistant. Never route fallback traffic to Jit.
