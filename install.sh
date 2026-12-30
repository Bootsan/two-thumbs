#!/usr/bin/env bash
# Two Thumbs, a faster touch keyboard for GNOME.
#   bash install.sh             installs or updates
#   bash install.sh uninstall   removes everything
set -euo pipefail

HERE=$(cd "$(dirname "$0")" && pwd)
UUID=two-thumbs@tablet
RULE=/etc/udev/rules.d/71-two-thumbs-vibration.rules
DATA=${XDG_DATA_HOME:-$HOME/.local/share}
FOLDER=$DATA/gnome-shell/extensions/$UUID

say() { # English, French
  case ${LC_ALL:-${LC_MESSAGES:-${LANG:-}}} in fr*) echo "$2" ;; *) echo "$1" ;; esac
}

if [ "$(id -u)" = 0 ]; then
  say "Run this as your normal user, without sudo." "À lancer avec ton compte normal, sans sudo." >&2
  exit 1
fi

set_enabled() { # add|remove
  local list
  list=$(gsettings get org.gnome.shell enabled-extensions)
  list=${list#@as }
  list=$(printf '%s' "$list" | sed "s/, '$UUID'//; s/'$UUID', //; s/'$UUID'//")
  if [ "$1" = add ]; then
    if [ "$list" = "[]" ]; then list="['$UUID']"; else list="${list%]}, '$UUID']"; fi
  fi
  gsettings set org.gnome.shell enabled-extensions "$list"
}

# Vibration motors belong to root: a udev rule opens this one to the person logged in.
allow_vibration() {
  local name
  if ! name=$(python3 -I "$FOLDER/vibration.py" --name); then
    say "Vibration: no motor found. Everything else works." \
        "Vibration : aucun moteur trouvé. Tout le reste marche."
    return 0
  fi
  if ! python3 -I "$FOLDER/vibration.py" --status >/dev/null; then
    case $name in *[!A-Za-z0-9\ ._:-]*) return 0 ;; esac
    say "Vibration: your password is needed once, to allow access to the motor ($name)." \
        "Vibration : ton mot de passe sert une seule fois, à autoriser l'accès au moteur ($name)."
    if ! printf 'ACTION!="remove", SUBSYSTEM=="input", KERNEL=="event*", ATTRS{name}=="%s", TAG+="uaccess"\n' "$name" |
        sudo tee "$RULE" >/dev/null; then
      say "Vibration not allowed. Everything else works." "Vibration non autorisée. Tout le reste marche."
      return 0
    fi
    sudo udevadm control --reload
    sudo udevadm trigger --settle --subsystem-match=input --action=change
  fi
}

case ${1:-install} in
  install)
    rm -rf "$FOLDER"
    mkdir -p "$FOLDER"
    cp -r "$HERE"/extension/. "$FOLDER/"
    set_enabled add
    allow_vibration
    say "Two Thumbs is installed. Log out and back in to start it." \
        "Two Thumbs est installé. Ferme ta session et rouvre-la pour l'activer."
    say "Settings: Extensions app, Two Thumbs." "Réglages : application Extensions, Two Thumbs."
    ;;
  uninstall)
    set_enabled remove
    rm -rf "$FOLDER" "$DATA/two-thumbs" # and the learned words
    if [ -e "$RULE" ]; then
      { sudo rm -f "$RULE" && sudo udevadm control --reload; } || echo "sudo rm $RULE"
    fi
    say "Two Thumbs is removed. GNOME's own keyboard is back." \
        "Two Thumbs est retiré. Le clavier de GNOME est revenu."
    ;;
  *) echo "Usage: bash install.sh [uninstall]" >&2; exit 2 ;;
esac
