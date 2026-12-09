import http from 'http';
import fs from 'fs';
import path from 'path';
import { exec } from 'child_process';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = 5173;
const DIST_DIR = path.join(__dirname, 'dist');

// Vocal Queue Logic
const speechQueue = [];
let isProcessing = false;

const processQueue = () => {
    if (isProcessing || speechQueue.length === 0) return;
    
    isProcessing = true;
    const text = speechQueue.shift();
    
    console.log(`[ProductionVoice] Speaking: "${text}"`);
    // Native Mac 'say' with fallback handling
    exec(`say -r 185 "${text.replace(/"/g, '')}"`, (err) => {
        if (err) console.error('[ProductionVoice] Error:', err);
        
        setTimeout(() => {
            isProcessing = false;
            processQueue();
        }, 250);
    });
};

const server = http.createServer((req, res) => {
    const url = new URL(req.url, `http://${req.headers.host}`);
    
    // 1. Native Vocal Endpoint
    if (url.pathname === '/native-say') {
        const text = url.searchParams.get('text');
        if (text) {
            speechQueue.push(text);
            processQueue();
        }
        res.writeHead(200, { 'Access-Control-Allow-Origin': '*' });
        res.end('OK');
        return;
    }

    // 2. System Info Endpoint
    if (url.pathname === '/system-info') {
        const cmd = `/System/Library/PrivateFrameworks/Apple80211.framework/Versions/Current/Resources/airport -I`;
        exec(cmd, (err, stdout) => {
            const wifiData = {};
            if (!err) {
                stdout.split('\n').forEach(line => {
                    const parts = line.split(':').map(s => s.trim());
                    if (parts.length === 2) wifiData[parts[0]] = parts[1];
                });
            }
            
            exec('system_profiler SPHardwareDataType', (hErr, hStdout) => {
                const hardware = hStdout || "Hardware info unavailable";
                const response = {
                    wifi: {
                        ssid: wifiData['SSID'] || "Disconnected",
                        rssi: wifiData['agrCtlRSSI'] || "Unknown",
                        noise: wifiData['agrCtlNoise'] || "Unknown"
                    },
                    hardware: hardware.split('\n').slice(0, 10).join('\n') // Subset for brevity
                };
                res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
                res.end(JSON.stringify(response));
            });
        });
        return;
    }

    // 3. Application Control Endpoint
    if (url.pathname === '/open-app') {
        const appName = url.searchParams.get('name');
        if (appName) {
            console.log(`[SystemBridge] Opening Application: ${appName}`);
            exec(`open -a "${appName.replace(/"/g, '')}"`, (err) => {
                if (err) console.error('[SystemBridge] Failed to open app:', err);
                res.writeHead(err ? 500 : 200, { 'Access-Control-Allow-Origin': '*' });
                res.end(err ? 'Error' : 'OK');
            });
            return;
        }
    }

    // 4. Static File Serving
    let filePath = path.join(DIST_DIR, url.pathname === '/' ? 'index.html' : url.pathname);
    
    const extname = path.extname(filePath);
    const contentTypes = {
        '.html': 'text/html',
        '.js': 'text/javascript',
        '.css': 'text/css',
        '.json': 'application/json',
        '.png': 'image/png',
        '.jpg': 'image/jpg',
        '.svg': 'image/svg+xml',
        '.wav': 'audio/wav',
        '.mp3': 'audio/mpeg'
    };

    const contentType = contentTypes[extname] || 'application/octet-stream';

    fs.readFile(filePath, (error, content) => {
        if (error) {
            if (error.code === 'ENOENT') {
                // If file not found, serve index.html (for SPA routing)
                fs.readFile(path.join(DIST_DIR, 'index.html'), (err, content) => {
                    res.writeHead(200, { 'Content-Type': 'text/html' });
                    res.end(content, 'utf-8');
                });
            } else {
                res.writeHead(500);
                res.end(`Server Error: ${error.code}`);
            }
        } else {
            res.writeHead(200, { 'Content-Type': contentType });
            res.end(content, 'utf-8');
        }
    });
});

server.listen(PORT, () => {
    console.log(`🚀 Agent Epsilon: Production HUD active on http://localhost:${PORT}`);
    console.log(`🎤 Native Vocal Bridge: Synchronized.`);
});
