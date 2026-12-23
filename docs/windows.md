# On Windows

TV Tender runs on a Windows PC that stays switched on: a desktop, a mini PC or a home server. The installer sets
everything up. There's no Docker and nothing else to install first. TV Tender runs in the background as a Windows
service, so it starts with the PC, even when nobody is signed in.

> [!NOTE]
> The Windows version is new. If something here doesn't match what you see, please
> [open an issue](https://github.com/tvtender/tvtender/issues) so we can fix it.

**Contents:** [What you need](#what-you-need) · [Install](#install) · [Give the PC a fixed address](#give-the-pc-a-fixed-address) ·
[TVs in other homes](#tvs-in-other-homes) · [Updating](#updating) · [Backups](#backups) · [Forgot your password](#forgot-your-password) ·
[Settings file](#the-settings-file) · [Uninstalling](#uninstalling) · [Problems](#problems)

## What you need

- Windows 10 or 11, 64-bit.
- About 1 GB of free disk space. TV Tender itself uses about 500 MB; channel lists, guides and backups use the rest.
- An administrator account on the PC (only to install).
- **A PC that stays on.** TVs can't watch while it's off or asleep. Check **Settings → System → Power** and set
  sleep to **Never**, at least when the PC is plugged in. The screen can still turn off.

## Install

1. Download **TVTender-<version>-setup.exe** from the
   [latest release](https://github.com/tvtender/tvtender/releases/latest) (under *Assets*).
2. Run it. Windows may show a blue **"Windows protected your PC"** box, because the installer isn't signed with a
   paid certificate. Click **More info**, then **Run anyway**. Then click **Yes** when Windows asks whether
   to allow changes.
3. Click through the installer. One page explains keeping the PC on and TVs in other homes; the defaults are
   right for most people.
4. On the last page you get two things:
   - **the address of TV Tender**, `http://localhost:3100` on this PC;
   - **a setup code**, like `K7QF-2M9X`.

   Leave **Open TV Tender in my browser** ticked and click **Finish**.
5. In the browser, enter the setup code with your email and a password. That makes you the admin. Then follow
   [First steps in the app](../README.md#first-steps-in-the-app).

The installer also:
- allows TVs **on your home network** to reach TV Tender (a Windows Firewall rule for private networks only, not
  public Wi-Fi);
- adds **TV Tender** and **TV Tender logs** to the Start menu.

TVs in this home connect to `http://<this PC's address>:3100`, for example `http://192.168.1.50:3100`. Admin →
Settings → Network shows the exact address.

## Give the PC a fixed address

Each TV app stores the address you type into it. If the PC's address changes, every TV stops working until you
type the new one. So ask your router to always give the PC the same address:

1. Open your router's page (often `http://192.168.1.1` or `http://192.168.0.1`; it's on the router's sticker).
2. Find **DHCP reservation**, **Address reservation** or **Static lease** (often under *LAN* or *Network*).
3. Pick this PC from the list and save.
4. Restart the PC, or restart TV Tender (see [Problems](#problems)), and check the address in Admin → Settings →
   Network.

## TVs in other homes

Out of the box, only TVs on this home network can reach TV Tender. For TVs somewhere else, for example at your
parents', pick one of these. Neither needs any ports opened on your router.

| | Tailscale | Cloudflare Tunnel |
| --- | --- | --- |
| Cost | Free plan | Free, but you need a domain (about $10 a year) |
| On each TV in another home | Install the Tailscale app and sign in | Nothing |
| TV address | `http://<pc-name>.<your-tailnet>.ts.net:3100` | `https://tv.example.com` |
| Best for | A few TVs you can set up in person | TVs you can't easily get to, or many of them |

Video never goes through TV Tender or the tunnel: TVs play straight from your provider. Only channel lists,
guides and logins do.

### Tailscale

1. **On this PC:** install [Tailscale for Windows](https://tailscale.com/download/windows) and sign in.
2. **Let Tailscale devices reach TV Tender.** Windows often counts the Tailscale network as public, which the
   installer's firewall rule leaves out. This rule lets your Tailscale devices in either way. In an administrator PowerShell window (Start → type *PowerShell* →
   **Run as administrator**), run:

   ```powershell
   New-NetFirewallRule -Name TVTender-Tailscale -DisplayName "TV Tender (Tailscale)" -Direction Inbound -Protocol TCP -LocalPort 3100 -RemoteAddress 100.64.0.0/10 -Action Allow
   ```

   `100.64.0.0/10` is Tailscale's address range, so this lets in only your own Tailscale devices.
3. **Find the PC's Tailscale name:** in the [Tailscale admin console](https://login.tailscale.com/admin/machines),
   the PC's full name looks like `tvpc.tail1234.ts.net`. (Turn on **MagicDNS** under *DNS* if it isn't on.)
4. **Tell TV Tender that address** in the [settings file](#the-settings-file):
   `"publicUrl": "http://tvpc.tail1234.ts.net:3100"`, then restart TV Tender. TVs at home that use the home
   address keep working as before.
5. **On each TV in another home:** install Tailscale from its app store, sign in with the same account, then set
   up the TV app with `http://tvpc.tail1234.ts.net:3100`.

### Cloudflare Tunnel

You need a domain whose DNS is on Cloudflare (a free account; [moving a domain's DNS](https://developers.cloudflare.com/dns/zone-setups/full-setup/setup/) takes a few minutes).

1. In the [Cloudflare dashboard](https://dash.cloudflare.com/): **Zero Trust** → **Networks** → **Tunnels** →
   **Create a tunnel** → **Cloudflared**. Give it a name such as `tvtender`.
2. Choose **Windows**, and run the install command it shows in an administrator PowerShell window on this PC.
   The tunnel then shows as *Healthy*.
3. Add a **public hostname**: a subdomain such as `tv` on your domain, service type **HTTP**, URL
   `localhost:3100`. Save.
4. Check that `https://tv.example.com` opens TV Tender's sign-in page.
5. **Tell TV Tender that address** in the [settings file](#the-settings-file):
   `"publicUrl": "https://tv.example.com"`, then restart TV Tender.
6. **On each TV in another home:** set up the TV app with `https://tv.example.com`, including the `https://`.

Cloudflare Access (the login page Cloudflare can put in front of a site) must stay **off** for this hostname:
TV apps can't sign in through it. TV Tender has its own logins.

## Updating

Admin → **Settings → Updates** tells you when there's a new version: click **Check for updates**, or turn on the
monthly check. To update, click **Download TV Tender <version> for Windows** there (or get the setup from the
[latest release](https://github.com/tvtender/tvtender/releases/latest)) and run it. It stops TV Tender, replaces
the program, keeps all your data and settings, and starts it again in about a minute. When the new version changes
the database, it makes a [backup](#backups) first.

## Backups

Every night after 3:15, TV Tender saves a backup of its database in `C:\ProgramData\TV Tender\backups`, and keeps
the **last 7 nights**. If the PC was off or asleep at that time, it makes one soon after it's back on. Each backup
is a few MB: guide listings are left out, because the next guide refresh rebuilds them.

`backups\config.json` is a copy of TV Tender's keys. Provider passwords in a backup are encrypted with them, so a
backup can't be used without it.

Admin → **Settings → About** shows the last backup, and an alert tells you when there's been none for 3 days.

These backups protect against mistakes and bad updates, not against the PC's disk failing. **Copy the `backups`
folder somewhere else now and then**: a USB stick, OneDrive, another PC. Only administrators can open
`C:\ProgramData\TV Tender`, so Windows asks to **Continue** the first time you open it.

**To restore a backup**, in an administrator PowerShell window:

```powershell
powershell -ExecutionPolicy Bypass -File "C:\Program Files\TV Tender\restore.ps1" "C:\ProgramData\TV Tender\backups\tvtender-20261216-031500.dump"
```

Use the name of the backup you want (they're named by date and time). TV Tender stops, restores and starts again.
The backup is restored into a copy first, so if anything goes wrong your current data stays as it was. Then open
Admin → Guide → **Refresh now** to rebuild the guide.

**Moving to a new PC:** install TV Tender on the new PC, copy a backup *together with* its `config.json` into a
folder there, and run the restore command with that backup. It picks up the old PC's keys from `config.json`, so
provider passwords keep working. Give the new PC [a fixed address](#give-the-pc-a-fixed-address), the same one as
the old PC if you can, so the TVs don't need changing.

## Forgot your password

In an administrator PowerShell window, see which accounts can sign in, then give yours a new password:

```powershell
powershell -ExecutionPolicy Bypass -File "C:\Program Files\TV Tender\reset-password.ps1"
powershell -ExecutionPolicy Bypass -File "C:\Program Files\TV Tender\reset-password.ps1" you@example.com
```

It prints the new password once and signs that account out everywhere. If sign-in then says there were too many
tries, wait 15 minutes.

## The settings file

Most settings are in the admin pages. A few that TV Tender needs before it starts are in
`C:\ProgramData\TV Tender\config.json`:

| Setting | What it does |
| --- | --- |
| `port` | The port TVs and the admin use. Default `3100`. |
| `publicUrl` | The address TVs in other homes use (see [TVs in other homes](#tvs-in-other-homes)). Empty means this PC's home address. TVs that connect on the home address always get that one back. |

Leave the other entries alone: they're TV Tender's generated keys and database settings.

**To change it:** Start → type *Notepad* → right-click → **Run as administrator** → **File → Open** →
`C:\ProgramData\TV Tender\config.json` (choose *All files* to see it). Change the value, keeping the quotes, and
save. Then restart TV Tender.

**After changing `port`**, run the installer again (the same version is fine): it updates the firewall rule to
the new port.

## Uninstalling

**Settings → Apps → Installed apps → TV Tender → Uninstall.** It stops TV Tender, removes the program and the
firewall rule, then asks whether to delete your data too. Choose **No** to keep it in `C:\ProgramData\TV Tender`:
installing again later brings everything back. The Tailscale firewall rule, if you added one, stays; remove it
with `Remove-NetFirewallRule -Name TVTender-Tailscale`.

## Problems

**Restart TV Tender:** Start → type *Services* → open it → find **TV Tender** → right-click → **Restart**.
Or in an administrator PowerShell window: `Restart-Service TVTender`.

**Logs:** Start menu → **TV Tender logs** (Windows asks to **Continue**). `TVTender.out.log` is the app,
`TVTender.err.log` its errors, `postgres.log` the database.

**Lost the setup code** (before the first admin account exists): restart TV Tender, then open
`C:\ProgramData\TV Tender\setup-code.txt` with an administrator Notepad. Each start makes a new code.

**TVs at home can't connect:**
- Is the PC's network set to **Private**? Settings → Network & internet → your Wi-Fi or Ethernet → **Private
  network**. On a *Public* network, Windows blocks TVs from reaching the PC.
- Is the address right? Admin → Settings → Network shows the one TVs use.
- Is the PC awake?

**Port 3100 is taken** (TV Tender doesn't start, and `TVTender.err.log` says `EADDRINUSE`): another program uses
the port. Change `port` in the [settings file](#the-settings-file), then run the installer again.

**TV Tender doesn't start after an update:** look at the logs, then
[open an issue](https://github.com/tvtender/tvtender/issues) with the last lines of `TVTender.err.log`. Your data
is safe: an update never deletes it, and the backups are there too.
