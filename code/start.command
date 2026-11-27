#!/bin/bash
cd "$(dirname "$0")"
if ! command -v node >/dev/null 2>&1; then echo "Node.js not found. Install Node 22+ from https://nodejs.org then run this again."; read -n 1; exit 1; fi
(sleep 2 && open http://localhost:4321) &
node server.js "$@"
