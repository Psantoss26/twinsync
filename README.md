# TwinSync

Keeps an Ubuntu **laptop as a copy of your main desktop**: same apps, same GNOME settings, same app configuration, same boot menu look. The desktop is the **main** machine and publishes a snapshot to a NAS; the laptop is the **secondary** and picks it up whenever it is on — at home or away over Tailscale — even if the desktop is off.

```
desktop ──gemelo capturar──▶ NAS (snapshot over SSH) ◀──gemelo sincronizar── laptop
           (hourly, only if something changed)       (checks at login and hourly)
```

**Nothing is applied on the laptop behind your back.** It only checks for changes and notifies you; the TwinSync top-bar menu lists them (grouped: files, extensions, GNOME settings, apps) and you apply them with **Aplicar cambios**, or `gemelo aplicar`.

The command-line tool is called `gemelo`; its messages are in Spanish.

## What gets replicated

| Part | How |
|---|---|
| Manually installed apt packages, third-party apt repos and their keys | installed with `gemelo instalar` (asks for your password) |
| Snaps (with channel and `--classic`) and flatpaks | same as apt |
| GNOME settings (dconf): dock, shortcuts, theme, wallpaper, enabled extensions and their options | applied when you choose *Aplicar cambios* |
| Dotfiles, oh-my-zsh, VS Code / Cursor settings, GTK, autostart, installed extensions, fonts, icons, themes, launchers, Nautilus scripts, wallpaper | applied when you choose *Aplicar cambios* |
| GRUB look: theme, resolution, menu style and timeout (never kernel options) | written to `/etc/default/grub.d/90-gemelo-tema.cfg` by `gemelo instalar` |

**Smart about differences between machines**

- An app already installed on the laptop in another format (e.g. Spotify `.deb` vs snap) is recognised by its launcher name and not installed twice.
- Dock icons are translated to the laptop's equivalent launcher, keeping their position (`md.obsidian.Obsidian.desktop` → `obsidian.desktop`).
- Machine-specific settings are skipped: drivers, kernel and firmware packages, display scaling, touchpad, power, window sizes, backup locations, monitored disks.
- Secrets are never copied: keys, tokens, `~/.ssh`, browser data. `.deb` files without a repository are listed for manual install.

**Uninstalls:** when you remove an app on the desktop, the laptop proposes removing it (`gemelo quitar`) or keeping it (`gemelo ignorar`). Laptop-only apps are never touched.

**Backups:** before overwriting a file or the dconf settings, the previous version is saved in `~/.local/state/gemelo/copias/<date>/`. To restore GNOME settings: `dconf load / < ~/.local/state/gemelo/copias/<date>/dconf-antes.ini`.

## Install

**Desktop (main)**

```bash
./instalar.sh principal && gemelo capturar
```

**Laptop (secondary)** — needs Tailscale and passwordless SSH to the NAS (`ssh-copy-id <nas-host>`):

```bash
ssh <nas-host> 'cat /volume4/PC-Linux/gemelo/programa.tar.gz' | tar xz -C /tmp && /tmp/gemelo/instalar.sh secundario
```

```bash
gemelo diferencias && gemelo aplicar && gemelo instalar
```

On the laptop the program lives in `~/.local/share/gemelo/programa` and updates itself when you apply changes. New extensions load after logging out and back in (required on Wayland).

## Usage

| Command | What it does |
|---|---|
| `gemelo sincronizar` | main: publishes a snapshot · secondary: checks for changes, never applies; what the systemd timer runs |
| `gemelo diferencias` | shows what applying would change, without touching anything |
| `gemelo aplicar` | applies the pending configuration changes (files, GNOME settings, TwinSync update) |
| `gemelo instalar [apt:x snap:y]` | installs pending apps, repos and the GRUB theme |
| `gemelo quitar --todo` / `gemelo ignorar --todo` | resolves uninstalls coming from the main machine |
| `gemelo estado` | summary; `--json` for scripts |
| `gemelo capturar --simular` | what would be captured, without uploading |

The **TwinSync** top-bar indicator (`twinsync@psantoss26`) shows the status and lists pending changes and gives access to apply them, check now, install apps and review uninstalls. Log: `~/.local/state/gemelo/registro.log`.

## Configuration

`~/.config/gemelo/config.toml` — see `config.ejemplo.toml`. Lists ending in `_extra` are added to the defaults:

```toml
[archivos]
incluir_extra = [".config/jarvis/url"]
excluir_extra = [".config/autostart/sunshine.desktop"]
```

## Tests

```bash
python3 -m unittest discover -s tests
```

## License

[MIT](LICENSE)
