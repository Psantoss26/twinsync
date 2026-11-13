#!/usr/bin/env bash
# Instala gemelo en este equipo.
#   ./instalar.sh principal    → sobremesa (usa el programa desde esta carpeta)
#   ./instalar.sh secundario   → portátil (copia el programa a ~/.local/share/gemelo/programa
#                                 y a partir de ahí se actualiza solo desde el NAS)
# Variables opcionales: GEMELO_HOST (host SSH del NAS), GEMELO_RUTA (carpeta en el NAS).
set -euo pipefail

ROL="${1:-}"
if [[ "$ROL" != principal && "$ROL" != secundario ]]; then
    echo "Uso: $0 principal|secundario" >&2
    exit 1
fi

ORIGEN="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CONFIG_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/gemelo"
EXT_DIR="$HOME/.local/share/gnome-shell/extensions"
UNIT_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"

python3 -c 'import sys; sys.exit(sys.version_info < (3, 11))' \
    || { echo "Hace falta Python 3.11 o superior." >&2; exit 1; }
for c in ssh dconf pkexec; do
    command -v "$c" >/dev/null || { echo "Falta el comando $c." >&2; exit 1; }
done

if [[ "$ROL" == secundario ]]; then
    DESTINO="$HOME/.local/share/gemelo/programa"
    if [[ "$ORIGEN" != "$DESTINO" ]]; then
        mkdir -p "$DESTINO"
        tar -C "$ORIGEN" --exclude=.git --exclude=__pycache__ -cf - . | tar -C "$DESTINO" -xf -
        ORIGEN="$DESTINO"
    fi
    HOST_DEFECTO="nas-remoto"
else
    HOST_DEFECTO="nas"
fi
HOST="${GEMELO_HOST:-$HOST_DEFECTO}"
RUTA="${GEMELO_RUTA:-/volume4/PC-Linux/gemelo}"

chmod +x "$ORIGEN/gemelo"
mkdir -p "$HOME/.local/bin"
ln -sfn "$ORIGEN/gemelo" "$HOME/.local/bin/gemelo"
echo "✓ comando: ~/.local/bin/gemelo → $ORIGEN/gemelo"

mkdir -p "$CONFIG_DIR"
if [[ ! -f "$CONFIG_DIR/config.toml" ]]; then
    sed -e "s|^rol = .*|rol = \"$ROL\"|" \
        -e "s|^host = .*|host = \"$HOST\"|" \
        -e "s|^ruta = .*|ruta = \"$RUTA\"|" \
        "$ORIGEN/config.ejemplo.toml" > "$CONFIG_DIR/config.toml"
    echo "✓ configuración: $CONFIG_DIR/config.toml (rol $ROL, NAS $HOST)"
else
    echo "· configuración existente conservada: $CONFIG_DIR/config.toml"
fi

mkdir -p "$UNIT_DIR"
cp "$ORIGEN/systemd/gemelo.service" "$ORIGEN/systemd/gemelo.timer" "$UNIT_DIR/"
systemctl --user daemon-reload
systemctl --user enable --now gemelo.timer >/dev/null
echo "✓ temporizador systemd activo (al iniciar sesión y cada hora)"

UUID="twinsync@psantoss26"
mkdir -p "$EXT_DIR"
# Nombre antiguo de la extensión (gemelo@pablo): se quita.
if [[ -L "$EXT_DIR/gemelo@pablo" || -e "$EXT_DIR/gemelo@pablo" ]]; then
    gnome-extensions disable gemelo@pablo 2>/dev/null || true
    rm -rf "${EXT_DIR:?}/gemelo@pablo"
fi
ln -sfn "$ORIGEN/extension/$UUID" "$EXT_DIR/$UUID"
actuales="$(gsettings get org.gnome.shell enabled-extensions)"
nuevas="$(python3 -c "import ast,sys;l=[x for x in ast.literal_eval(sys.argv[1].replace('@as ','')) if x!='gemelo@pablo'];l+=[sys.argv[2]] if sys.argv[2] not in l else [];print(l)" "$actuales" "$UUID")"
gsettings set org.gnome.shell enabled-extensions "$nuevas"
if gnome-extensions enable "$UUID" 2>/dev/null; then
    echo "✓ extensión TwinSync activada"
else
    echo "· extensión instalada: cierra sesión y vuelve a entrar; si no aparece, actívala en Extensiones"
fi

if ssh -o BatchMode=yes -o ConnectTimeout=8 "$HOST" true 2>/dev/null; then
    echo "✓ conexión SSH con el NAS ($HOST)"
else
    cat <<EOF
! No hay acceso SSH sin contraseña a "$HOST". Hazlo una vez a mano:
    ssh-keygen -t ed25519            # solo si no tienes clave
    ssh-copy-id $HOST                # acepta la huella y pon la contraseña del NAS
  y comprueba con:  ssh $HOST true
EOF
fi

echo
if [[ "$ROL" == principal ]]; then
    echo "Siguiente paso: gemelo capturar   (publica la primera instantánea)"
else
    echo "Siguiente paso: gemelo diferencias   (ver qué cambiará)   y luego   gemelo aplicar"
fi
