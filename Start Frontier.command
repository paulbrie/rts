#!/bin/zsh
# Finder may start Terminal without the Node version manager on PATH.
cd "${0:A:h}" || exit 1
export PORT="${PORT:-4173}"
url="http://127.0.0.1:$PORT/"

frontier_ready() {
  curl --noproxy '*' -fs --max-time 2 "${url}api/active" | grep -q '"data":\['
}
show_frontier() {
  echo "Frontier Command is ready at $url"
  if [[ "$1" != --no-open ]]; then
    open "$url"
  fi
}
if frontier_ready; then
  show_frontier "$1"
  exit $?
fi

if ! node -e 'process.exit(Number(process.versions.node.split(".")[0]) < 24 ? 1 : 0)' 2>/dev/null; then
  candidates=("${NVM_DIR:-$HOME/.nvm}"/versions/node/v24.*/bin/node(NOn))
  if (( ! ${#candidates} )); then
    echo "Install Node.js 24 to run Frontier Command."
    exit 1
  fi
  export PATH="${candidates[1]:h}:$PATH"
fi

echo "Keep this Terminal window open while playing. Press Control-C to stop the server."
(
  for attempt in {1..50}; do
    if frontier_ready; then
      show_frontier "$1"
      exit
    fi
    sleep 0.2
  done
  echo "The game hasn't responded yet. Check the messages in this window."
) &
exec node serve.mjs
