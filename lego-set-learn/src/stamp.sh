#!/bin/sh
# Give every script link the same new version, so that a browser never mixes old and new files: src/stamp.sh 4
cd "$(dirname "$0")/.." || exit 1
sed -i -E "s#(['\"]\.?/?(app|data|render|solver|again|again-worker|search|book|joints)\.js|style\.css|search\.wasm)(\?v=[0-9]+)?#\1?v=$1#g" index.html app.js data.js render.js solver.js again.js again-worker.js search.js book.js joints.js
