#!/usr/bin/env bash
# Opens the menu full-screen on a TV connected to this computer (Raspberry Pi / mini PC).
# Add to the desktop's autostart so it launches after every power cut.
URL="${1:-http://localhost:3000/display?screen=main}"
xset s off 2>/dev/null; xset -dpms 2>/dev/null; xset s noblank 2>/dev/null   # never blank the screen
until curl -s -o /dev/null "http://localhost:3000/healthz"; do sleep 2; done  # wait for the server
exec chromium-browser --kiosk --noerrdialogs --disable-infobars --incognito=false \
  --check-for-update-interval=31536000 --autoplay-policy=no-user-gesture-required "$URL" 2>/dev/null \
  || exec chromium --kiosk --noerrdialogs --disable-infobars "$URL"
