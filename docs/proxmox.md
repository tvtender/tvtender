# On Proxmox

TV Tender runs well in a small Proxmox **LXC container** with Docker inside it. You create the container once,
then install TV Tender in it with the usual one-line installer. Settings → Network, backups and updates work
the same as on any other Linux machine.

> [!NOTE]
> We haven't tested every Proxmox version and storage type ourselves. If a step doesn't match what you see,
> please [open an issue](https://github.com/tvtender/tvtender/issues) so we can fix this page.

## 1. Create the container

**What it needs:** Debian 12, 2 CPU cores, 2 GB of memory (TV Tender stays under about 1 GB, the rest is
headroom), 512 MB swap, 8 GB of disk, and the **nesting** and **keyctl** features, which Docker needs inside an
unprivileged container.

**In the Proxmox web interface:**

1. Download the template: your storage (e.g. *local*) → **CT Templates** → **Templates** → pick
   **debian-12-standard** → **Download**.
2. **Create CT**:
   - *General*: a hostname such as `tvtender`, a root password. Leave **Unprivileged container** ticked.
   - *Template*: the debian-12-standard template.
   - *Disks*: 8 GB.
   - *CPU*: 2 cores. *Memory*: 2048 MB, swap 512 MB.
   - *Network*: DHCP on your usual bridge (`vmbr0`) is fine.
   - Don't start it yet.
3. Select the new container → **Options** → **Features** → tick **keyctl** and **Nesting** → OK.
4. **Options** → **Start at boot** → Yes, so TV Tender comes back after a power cut. Then **Start**.

**Or from the Proxmox shell** (replace `120` with a free ID, and the template name with the one
`pveam available --section system | grep debian-12` lists):

```sh
pveam update
pveam download local debian-12-standard_<version>_amd64.tar.zst
pct create 120 local:vztmpl/debian-12-standard_<version>_amd64.tar.zst \
  --hostname tvtender --cores 2 --memory 2048 --swap 512 --rootfs local-lvm:8 \
  --net0 name=eth0,bridge=vmbr0,ip=dhcp --unprivileged 1 --features nesting=1,keyctl=1 \
  --onboot 1 --password
pct start 120
```

## 2. Install Docker and TV Tender inside it

Open the container's **Console** in the web interface (or `pct enter 120` from the Proxmox shell) and run:

```sh
apt update && apt install -y curl
curl -fsSL https://get.docker.com | sh
curl -fsSL https://github.com/tvtender/tvtender/releases/latest/download/install.sh | sh
```

The installer sees a home network and asks nothing. It prints the address to open (the container's own
address, e.g. `http://192.168.1.60:3100/setup`) and the one-time setup code. From here on, everything is the
same as in the [README](../README.md#first-steps-in-the-app).

**Give the container a fixed address** in your router ("DHCP reservation"), or set a static IP on its network
device in Proxmox. TVs store the address you type into them.

## 3. TVs in other homes

Choose it in **Settings → Network**, as on any other install ([which setup?](setups.md)):

- **Over HTTPS:** forward TCP port 443 on your router to the **container's** address (not the Proxmox host's).
- **Over Tailscale:** Tailscale needs the tun device inside the container. On the Proxmox host, add these two
  lines to `/etc/pve/lxc/120.conf` (your container's ID), restart the container, then install Tailscale inside
  it (`curl -fsSL https://tailscale.com/install.sh | sh` and `tailscale up`):

  ```
  lxc.cgroup2.devices.allow: c 10:200 rwm
  lxc.mount.entry: /dev/net/tun dev/net/tun none bind,create=file
  ```

## If Docker won't start

- **"permission denied" or containers that won't start:** check **nesting** and **keyctl** are both ticked
  (Options → Features), then restart the container.
- **On ZFS storage with an older Proxmox:** Docker's storage driver needs ZFS 2.2 or newer (Proxmox 8.1 and
  later). Update Proxmox, or run TV Tender in a small Debian **VM** instead (2 GB of memory, 8 GB of disk),
  which avoids container quirks entirely.

## Backups

Proxmox's own backup of the container (Datacenter → Backup) covers everything, including `.env`. TV Tender's
nightly `backup.sh` ([README](../README.md#backups)) is still worth setting up: it's a small database dump you
can restore on any machine.
