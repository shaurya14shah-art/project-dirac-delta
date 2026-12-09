#!/bin/bash

echo "🚀 Initiating Agent Epsilon: High-Performance Neural Redeploy..."

# 1. Purge legacy processes
echo "⚡ Killing legacy Vite instances..."
pkill -f vite

# 2. Clear caches
echo "🧹 Purging .vite dependency cache..."
rm -rf node_modules/.vite

# 3. Start production server
echo "🌀 Starting Production HUD Server..."
node server.production.js &

# 4. Wait for server readiness
echo "⏳ Synchronizing with localhost:5173..."
until $(curl --output /dev/null --silent --head --fail http://localhost:5173); do
    printf '.'
    sleep 1
done
echo " [LOCKED]"

# 5. Launch Standalone HUD Window
echo "🖥️ Launching Native Mac HUD Window..."
open -a "Google Chrome" --args --app=http://localhost:5173

echo "✅ Redeployment Complete. Agent Epsilon online."
