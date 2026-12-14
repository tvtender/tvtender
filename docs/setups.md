# Which setup?

TV Tender runs on any Linux machine with Docker that stays on: a Raspberry Pi, a home server, a NAS or a
small VPS. Where that machine is, and where the TVs are, decides how the TVs reach it. Everything else
(people, playlists, guide, alerts) works the same in every setup.

> [!TIP]
> **Video never goes through your server.** TVs get the channel list and guide from TV Tender, then stream
> straight from the provider. So a home server on ordinary broadband can look after TVs in other homes:
> its upload speed doesn't matter, and a Raspberry Pi or a 1 GB VPS is plenty.

## Pick one

```mermaid
flowchart TD
    A{"Are all the TVs in the same<br/>house as the server?"}
    A -- Yes --> H["🏠 <b>At home</b><br/>no domain, nothing opened"]
    A -- No --> B{"Where's the server?"}
    B -- "A VPS" --> V["☁️ <b>On a VPS</b><br/>built-in HTTPS"]
    B -- "At home" --> C{"Can you open port 443<br/>on the router?"}
    C -- Yes --> P["🌍 <b>Home server, open to the internet</b><br/>built-in HTTPS"]
    C -- "No, or you'd rather not" --> T["🔒 <b>Home server over Tailscale</b><br/>private, nothing opened"]
```

| | [At home](#at-home) | [On a VPS](#on-a-vps) | [Home, open to the internet](#home-server-open-to-the-internet) | [Home, over Tailscale](#home-server-over-tailscale) |
| --- | :---: | :---: | :---: | :---: |
| TVs in other homes | – | ✅ | ✅ | ✅ |
| Domain needed | – | ✅ | ✅ (dynamic DNS is fine) | – |
| Ports opened on your router | – | – | 443 | – |
| Works behind CGNAT | ✅ | ✅ | – | ✅ |
| Extra app on each remote TV | – | – | – | Tailscale |
| Costs | – | a few dollars a month | – | – (free plan) |
| Where to choose it | nothing to choose: a home install starts this way | installer: VPS → over HTTPS | Settings → Network: also in other homes, over HTTPS | Settings → Network: also in other homes, over Tailscale |

Already run Caddy, nginx or Traefik on the machine? See [Your own reverse proxy](#your-own-reverse-proxy).

> [!NOTE]
> **Changing it later.** Settings → Network switches between these from the browser. After a switch you have
> 5 minutes to press **Keep** (on the old address or the new one). If you don't, or the new setup doesn't
> start, the previous one comes back by itself, so a wrong choice can't lock you out.

> [!IMPORTANT]
> **Pick an address you can keep.** Each TV app stores the server address you type into it, and changing it
> means visiting every TV. A domain (or a Tailscale name) can follow you to a new server later; a bare IP
> address can't.

---

## At home

The server and every TV are in the same house. Nothing is reachable from the internet.

![At home: the server and three TVs on one home network, using the server's local http address. The router forwards no ports; video comes from the provider through the router straight to each TV.](img/setup-at-home.png)

1. **Give the server a fixed local address.** In your router, reserve its current address for it (often
   called *DHCP reservation*, *static lease* or *address reservation*). Otherwise the router may hand it a
   new address after a power cut, and every TV quietly stops working.
2. **Install**, and answer *on my home network*, then *only on this home network*:

   ```sh
   curl -fsSL https://github.com/tvtender/tvtender/releases/latest/download/install.sh | sh
   ```

3. **Set up each TV** with the address the installer prints (`http://<server-ip>:3100`) and the login from
   its person's card.

> [!WARNING]
> Don't forward port 3100 on your router to reach this setup from outside. It's plain http, so passwords
> would cross the internet unencrypted. For TVs elsewhere, use one of the setups below.

<details>
<summary>TVs on a guest network or VLAN</summary>

TVs on a separate guest network or VLAN usually can't reach devices on the main network. Put them on the
same network as the server, or allow TCP port 3100 from their network to the server's address.
</details>

---

## On a VPS

The simplest way to look after TVs in other homes. TV Tender gets a real HTTPS address, and nothing at home
changes.

![On a VPS: TVs in two other homes reach TV Tender over HTTPS (only port 443 open, Caddy with a Let's Encrypt certificate) for the channel list and guide; each channel start is a redirect, and video goes straight from the provider to each TV.](img/setup-vps.png)

1. **Get a small VPS** (1 GB of RAM is enough) with Docker and the Compose plugin.
2. **Point a domain at it**: an `A` record (and `AAAA` for IPv6) for e.g. `tv.example.com`.
3. **Free ports 80 and 443** (nothing else may listen on them; the bundled Caddy uses both), and **allow 443
   in the firewall** (`sudo ufw allow 443/tcp` on Ubuntu). Port 80 can stay closed to the internet: see
   [why](#home-server-open-to-the-internet) below.
4. **Install**, answer *over HTTPS* (the installer sees it is on a VPS) and type the domain. The installer checks it points to
   this server and waits for the certificate; Caddy renews it by itself.
5. **Set up each TV** with `https://tv.example.com`.

> [!NOTE]
> **Using Cloudflare for DNS?** With built-in HTTPS, leave the record *DNS only* (grey cloud). Behind the
> orange cloud, every visitor would look like a Cloudflare address, so sign-in limits would count everyone
> together. To use Cloudflare's proxy, run [your own reverse proxy](#your-own-reverse-proxy) with Cloudflare's
> addresses as trusted proxies.

---

## Home server, open to the internet

The server stays at home and TVs in other homes reach it through your router, using HTTPS.

![Home server open to the internet: the router forwards only port 443 to the server; TVs in two other homes use HTTPS, a TV in the house uses the local address, and video goes straight from the provider to each TV.](img/setup-home-server.png)

1. **Check you're not behind CGNAT.** Compare the WAN or internet address on your router's status page with
   the one a "what is my IP" site shows. If they differ, or the router's starts with `100.64`–`100.127`, your
   provider shares one public address between customers, and ports can't be opened. Use
   [Tailscale](#home-server-over-tailscale) or [a VPS](#on-a-vps) instead.
2. **Get a domain that follows your home address.** Home addresses change from time to time, so use dynamic
   DNS: many routers have it built in, or use a free service. A name you own (`tv.example.com`) can point at
   the dynamic name with a `CNAME`.
3. **Give the server a fixed local address** (see [At home](#at-home)).
4. **Forward TCP port 443** on the router to that address. Port 80 isn't needed: Caddy proves the domain is
   yours over 443 when it fetches the certificate. (It still uses port 80 on the server itself, so keep that
   free there.)
5. **Install**, sign in, and in **Settings → Network** choose *Also in other homes, over HTTPS* and type the
   domain. The page checks the ports and the domain, switches, and shows whether the certificate works and
   what to check if it doesn't. (Or with the installer's `--reconfigure`.)
6. **Set up each TV** in another home with `https://tv.example.com`, including the `https://`. TVs in the
   house use the local address the installer prints, `http://<server-ip>:3100`: some routers can't reach
   their own public address from inside ("NAT loopback").

> [!NOTE]
> **Why leave port 80 closed?** Port 80 is plain http. If it's open, a TV app set up with `http://` by
> mistake still works, but only after sending its login across the internet unencrypted, then being
> redirected. With 80 closed, that mistake fails straight away and you notice.

> [!WARNING]
> Your home's public address is now where the server lives. The sign-in page is rate-limited, but keep the
> server itself updated, and don't forward any other ports to it.

---

## Home server over Tailscale

The server stays at home and nothing is opened on the router. Remote TVs join your own private network with
[Tailscale](https://tailscale.com), which encrypts everything between them. Works behind CGNAT, and the free
personal plan covers a family.

![Home server over Tailscale: no ports forwarded on the router; TVs in two other homes run the Tailscale app and reach the server's 100.x.y.z address through the encrypted tunnel, and video goes straight from the provider to each TV.](img/setup-tailscale.png)

1. **Install Tailscale on the server** and sign in (`sudo tailscale up`).
2. **Install TV Tender**, sign in, and in **Settings → Network** choose *Also in other homes, over Tailscale*
   (or use the installer's `--reconfigure`). TV Tender finds the server's Tailscale address (`100.x.y.z`) and makes it the address TVs are given.
3. **On each remote TV**, install the Tailscale app (Android TV and Google TV have it in the Play Store) and
   sign in to the same account. Then set up the TV app with `http://100.x.y.z:3100`. TVs in the house use
   the local address without Tailscale.
4. **In the Tailscale admin console, turn off key expiry** for the TVs and the server. Otherwise each one
   signs out after a few months and its channels stop working until someone signs it in again.

<details>
<summary>On a VPS instead</summary>

Answer *on a VPS*, then *over Tailscale*. TV Tender then listens on the Tailscale address only, so nothing
is open to the internet. The installer prints three commands that make Docker start after Tailscale when
the VPS reboots; run them once.
</details>

> [!IMPORTANT]
> Before leaving a TV, restart it and check that Tailscale connects again by itself and the channels load.
> Don't choose an *exit node* on the TVs: video should go straight to the provider, not through your home.

The traffic is plain http inside Tailscale, but Tailscale encrypts it end to end, so passwords don't cross
the internet in the clear.

---

## Your own reverse proxy

Already running Caddy, nginx, Traefik or a Cloudflare setup on the same machine? Let it handle TV Tender too.

1. **Install**, answer where the server is, then *I'll use my own reverse proxy*, and type the domain. The
   app listens on `127.0.0.1:3101`, for this machine only.
2. Proxy your site to `127.0.0.1:3101`, and **overwrite `X-Real-IP` with the visitor's address**: the app
   uses it for sign-in rate limits. [install/Caddyfile.example](../install/Caddyfile.example) is a ready-made
   Caddy site, including Cloudflare's trusted proxies and keeping passwords out of the access log.

> [!WARNING]
> Behind Cloudflare, keep challenges (Bot Fight Mode, "I'm Under Attack", challenge rules) away from
> `/player_api.php`, `/get.php`, `/xmltv.php`, `/live/` and `/timeshift/`. TV apps can't solve them.

---

## Good to know, whatever you pick

- **What the provider sees.** Channel list, guide and account checks come from the server's address, a few
  times a day. Video comes from each TV's own address, and the provider's connection limit counts TVs that
  are watching, not the server. A few providers refuse data-centre addresses for logins: if syncing fails on
  a VPS but works from home, that's the likely reason.
- **Some apps can't follow https to http.** Most providers stream over plain http. TiviMate, IPTV Smarters,
  VLC and mpv-based players follow the redirect fine. Some apps built on Android's stock player don't: see
  [Plain-http player address](../README.md#plain-http-player-address).
- **Switching later.** Run the installer with `--reconfigure` and answer the questions again. Your secrets
  and data stay. If the address TVs use changes, each TV needs the new one.

  ```sh
  curl -fsSL https://github.com/tvtender/tvtender/releases/latest/download/install.sh | sh -s -- --reconfigure
  ```
- **Moving to a new server.** Install there, copy your `.env` and a backup across (see
  [Backups](../README.md#backups)). With a domain, point it at the new server and the TVs never notice.
