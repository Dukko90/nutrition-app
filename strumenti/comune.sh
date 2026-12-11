#!/usr/bin/env bash
# File comuni alle tre app (nutrition-app, gym-app, health-app), che devono restare identici.
#   strumenti/comune.sh          controlla che le copie negli altri repository siano uguali a queste
#   strumenti/comune.sh copia    ricopia i file comuni di questo repository negli altri due
# I repository stanno uno accanto all'altro (es. ~/Projects).
set -euo pipefail
QUI="$(cd "$(dirname "$0")/.." && pwd)"
SU="$(dirname "$QUI")"
APP=(nutrition-app gym-app health-app)
FILE=(comune.js apps-script/Comune.gs tests/fake-sheets.js tests/e2e-base.cjs strumenti/comune.sh strumenti/togli-funzioni.py)

diversi=0
for a in "${APP[@]}"; do
  [ "$SU/$a" = "$QUI" ] && continue
  if [ ! -d "$SU/$a" ]; then echo "manca $SU/$a"; diversi=1; continue; fi
  for f in "${FILE[@]}"; do
    if [ "${1:-}" = copia ]; then
      mkdir -p "$(dirname "$SU/$a/$f")"
      cp "$QUI/$f" "$SU/$a/$f"
      echo "copiato $f in $a"
    elif ! cmp -s "$QUI/$f" "$SU/$a/$f"; then
      echo "diverso: $a/$f"
      diversi=1
    fi
  done
done
if [ "${1:-}" != copia ]; then
  [ $diversi = 0 ] && echo "File comuni uguali nelle tre app." || { echo "Allinea con: strumenti/comune.sh copia (dal repository giusto)"; exit 1; }
fi
