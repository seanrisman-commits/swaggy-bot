#!/bin/bash
# Runs Swaggy Bot and keeps it running: restarts it when asked (dashboard / Claude) or if it crashes.
# Stop it with Ctrl+C.
cd "$(dirname "$0")"
while true; do
  SWAGGY_LOOP=1 node server.js "$@"
  code=$?
  [ $code -eq 0 ] && break
  if [ $code -eq 75 ]; then echo "↻ Restarting Swaggy Bot…"; else echo "Bot stopped unexpectedly (exit $code) – restarting in 5s…"; sleep 5; fi
  sleep 1
done
