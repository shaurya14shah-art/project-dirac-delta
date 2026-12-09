import { defineConfig } from 'vite';
import { exec } from 'child_process';

// Native Mac Vocal Bridge Plugin
const nativeVocalBridge = () => {
  const speechQueue = [];
  let isProcessing = false;

  const processQueue = () => {
    if (isProcessing || speechQueue.length === 0) return;
    
    isProcessing = true;
    const text = speechQueue.shift();
    
    console.log(`[NativeVoice] Speaking: "${text}"`);
    exec(`say -r 185 "${text.replace(/"/g, '')}"`, (err) => {
      if (err) console.error('[NativeVoice] Error:', err);
      
      // Wait a small gap before next speech
      setTimeout(() => {
        isProcessing = false;
        processQueue();
      }, 250);
    });
  };

  return {
    name: 'native-vocal-bridge',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.url.startsWith('/native-say')) {
          const url = new URL(req.url, `http://${req.headers.host}`);
          const text = url.searchParams.get('text');
          if (text) {
            speechQueue.push(text);
            processQueue();
          }
          res.end('OK');
          return;
        }

        if (req.url.startsWith('/system-info')) {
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
                hardware: hardware.split('\n').slice(0, 10).join('\n')
              };
              res.setHeader('Content-Type', 'application/json');
              res.end(JSON.stringify(response));
            });
          });
          return;
        }

        if (req.url.startsWith('/open-app')) {
          const url = new URL(req.url, `http://${req.headers.host}`);
          const appName = url.searchParams.get('name');
          if (appName) {
            exec(`open -a "${appName.replace(/"/g, '')}"`, (err) => {
              res.end(err ? 'Error' : 'OK');
            });
            return;
          }
        }

        next();
      });
    }
  };
};

export default defineConfig({
  base: './', // v44.15: Relative assets for Electron file:// protocol
  plugins: [nativeVocalBridge()],
  server: {
    proxy: {
      '/nvidia-api': {
        target: 'https://integrate.api.nvidia.com',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/nvidia-api/, ''),
        secure: true,
        timeout: 30000,
      },
      '/nvidia-speech': {
        target: 'https://api.nvcf.nvidia.com',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/nvidia-speech/, ''),
        secure: true,
        timeout: 60000,
      },
      '/tts-proxy': {
        target: 'https://translate.google.com',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/tts-proxy/, '/translate_tts?ie=UTF-8&tl=en&client=tw-ob&q='),
        secure: false,
      },
    },
    // Adding hmr settings to ensure any future config changes reload reliably
    hmr: {
      overlay: true
    },
    host: true, // EXPOSE TO NETWORK
    port: 5188
  },
});
