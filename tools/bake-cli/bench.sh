#!/bin/sh
# Durée du bake en ligne de commande sur de vrais maillages (étape 4.4 ; critère de l'étape 4.6 : un bake de plus de
# 30 s sur un maillage réel). Têtes de test-meshes/ (LeePerrySmith et houdon ramenées en mètres par pnpm bake-cli:rescale , voir docs/JOURNAL.md).
# Deux réglages : celui du budget §11 (boucle de 20 s, carte 2048²) et le preset sweat tel quel (boucle de 60 s, 1024²).
# Usage : sh tools/bake-cli/bench.sh   (depuis la racine du dépôt ; une à deux heures)
set -e
out=tools/shots/out/s44/bench
mkdir -p $out
for m in LeePerrySmith-m vitruvian_head houdon-m; do
  node --experimental-strip-types --no-warnings tools/bake-cli/src/main.ts test-meshes/$m.glb --set loopDuration=20 --res 2048 -q -o $out/$m-20s.dsweat --report $out/$m-20s.json
  node --experimental-strip-types --no-warnings tools/bake-cli/src/main.ts test-meshes/$m.glb -q -o $out/$m-60s.dsweat --report $out/$m-60s.json
done
