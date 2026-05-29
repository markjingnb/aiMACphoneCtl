const https = require('https');
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { exec } = require('child_process');
const { WebSocketServer } = require('ws');
const qrcodeTerminal = require('qrcode-terminal');
const QRCode = require('qrcode');
const jxa = require('./jxa_control');

const PORT = 8000;
const UPLOADS_DIR = path.join(__dirname, 'public', 'uploads');

// Ensure public and uploads directory exist
if (!fs.existsSync(path.join(__dirname, 'public'))) {
  fs.mkdirSync(path.join(__dirname, 'public'));
}
if (!fs.existsSync(UPLOADS_DIR)) {
  fs.mkdirSync(UPLOADS_DIR);
}

// Find local IP address
function getLocalIP() {
  const interfaces = os.networkInterfaces();
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name]) {
      if (iface.family === 'IPv4' && !iface.internal) {
        return iface.address;
      }
    }
  }
  return '127.0.0.1';
}

const localIP = getLocalIP();
const controllerURL = `https://${localIP}:${PORT}/controller.html`;
const localReceiverURL = `https://localhost:${PORT}/receiver.html`;

// Load SSL certificates
const sslOptions = {
  key: fs.readFileSync(path.join(__dirname, 'key.pem')),
  cert: fs.readFileSync(path.join(__dirname, 'cert.pem'))
};

// Create HTTPS server
const server = https.createServer(sslOptions, (req, res) => {
  // Handle raw binary file uploads
  if (req.method === 'POST' && req.url === '/upload') {
    const fileNameHeader = req.headers['x-file-name'];
    if (!fileNameHeader) {
      res.writeHead(400, { 'Content-Type': 'text/plain' });
      res.end('Missing X-File-Name header');
      return;
    }

    const fileName = decodeURIComponent(fileNameHeader);
    const safeFileName = path.basename(fileName).replace(/[^a-zA-Z0-9_.-]/g, '_');
    
    let targetDir = UPLOADS_DIR;
    const customDirHeader = req.headers['x-upload-dir'];
    if (customDirHeader) {
      const decodedDir = decodeURIComponent(customDirHeader);
      const expandedDir = decodedDir.replace(/^~/, os.homedir());
      try {
        if (!fs.existsSync(expandedDir)) {
          fs.mkdirSync(expandedDir, { recursive: true });
        }
        targetDir = expandedDir;
      } catch (err) {
        console.error("Failed to use custom upload dir, falling back to default:", err.message);
      }
    }
    
    const filePath = path.join(targetDir, safeFileName);
    const writeStream = fs.createWriteStream(filePath);

    req.pipe(writeStream);

    writeStream.on('finish', () => {
      console.log(`Saved uploaded file: ${safeFileName}`);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, filename: safeFileName }));

      // If it is a photo captured from the camera, automatically open it on the Mac!
      if (safeFileName.startsWith('camera_') || safeFileName.endsWith('.jpg') || safeFileName.endsWith('.jpeg') || safeFileName.endsWith('.png')) {
        console.log(`Auto-opening image on Mac: ${safeFileName}`);
        exec(`open "${filePath}"`);
      }
    });

    writeStream.on('error', (err) => {
      console.error('File save error:', err);
      res.writeHead(500, { 'Content-Type': 'text/plain' });
      res.end(`Server Error: ${err.message}`);
    });
    return;
  }

  // Handle files list API
  if (req.method === 'GET' && req.url === '/api/files') {
    fs.readdir(UPLOADS_DIR, (err, files) => {
      if (err) {
        res.writeHead(500, { 'Content-Type': 'text/plain' });
        res.end('Error listing files');
        return;
      }
      // Filter out hidden files like .DS_Store
      const fileList = files.filter(f => !f.startsWith('.')).map(f => {
        const stats = fs.statSync(path.join(UPLOADS_DIR, f));
        return {
          name: f,
          size: stats.size,
          time: stats.mtimeMs
        };
      });
      // Sort by newest first
      fileList.sort((a, b) => b.time - a.time);

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(fileList));
    });
    return;
  }

  // Serve dynamic QR code image
  if (req.method === 'GET' && req.url === '/qr.png') {
    res.writeHead(200, { 'Content-Type': 'image/png' });
    QRCode.toBuffer(controllerURL, { type: 'png', margin: 2, width: 256 }, (err, buffer) => {
      if (err) {
        console.error('Failed to generate QR code image:', err);
        res.writeHead(500);
        res.end('QR Code generation error');
      } else {
        res.end(buffer);
      }
    });
    return;
  }

  // Serve static files
  let filePath = path.join(__dirname, 'public', req.url === '/' ? 'controller.html' : req.url);
  
  // Standard MIME types mapping
  const ext = path.extname(filePath).toLowerCase();
  const mimeTypes = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css',
    '.js': 'application/javascript',
    '.json': 'application/json',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.svg': 'image/svg+xml',
    '.wav': 'audio/wav',
    '.mp3': 'audio/mpeg'
  };

  fs.stat(filePath, (err, stats) => {
    if (err || !stats.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('404 Not Found');
      return;
    }

    res.writeHead(200, { 'Content-Type': mimeTypes[ext] || 'application/octet-stream' });
    fs.createReadStream(filePath).pipe(res);
  });
});

// Setup WebSocket server
const wss = new WebSocketServer({ noServer: true });

let receiverSocket = null;
const controllerSockets = new Set();

server.on('upgrade', (request, socket, head) => {
  wss.handleUpgrade(request, socket, head, (ws) => {
    wss.emit('connection', ws, request);
  });
});

wss.on('connection', (ws, req) => {
  const parsedUrl = new URL(req.url, `http://${req.headers.host}`);
  const clientType = parsedUrl.pathname;

  if (clientType === '/receiver') {
    receiverSocket = ws;
    console.log('Mac audio receiver connected');
    ws.on('close', () => {
      console.log('Mac audio receiver disconnected');
      if (receiverSocket === ws) receiverSocket = null;
    });
  } else if (clientType === '/controller') {
    controllerSockets.add(ws);
    console.log(`Phone controller connected. Total active: ${controllerSockets.size}`);
    
    // Notify controller of audio receiver status
    ws.send(JSON.stringify({ type: 'status', receiverActive: !!receiverSocket }));

    ws.on('message', (message, isBinary) => {
      // 1. If it's a binary message, it's a PCM audio stream chunk from the phone microphone
      if (isBinary) {
        if (receiverSocket && receiverSocket.readyState === receiverSocket.OPEN) {
          // Forward binary audio bytes directly to the receiver running on the Mac mini Safari
          receiverSocket.send(message);
        }
        return;
      }

      // 2. If it's a text message, it's a control event (mouse/keyboard/etc.)
      try {
        const event = JSON.parse(message.toString());
        handleControlEvent(event);
      } catch (err) {
        console.error('Failed to parse WebSocket text message:', err);
      }
    });

    ws.on('close', () => {
      controllerSockets.delete(ws);
      console.log(`Phone controller disconnected. Total active: ${controllerSockets.size}`);
    });
  }
});

// Process incoming remote control events from the phone
function handleControlEvent(event) {
  switch (event.type) {
    case 'move':
      jxa.moveMouse(event.dx, event.dy);
      break;
    case 'drag':
      jxa.dragMouse(event.dx, event.dy);
      break;
    case 'click':
      jxa.click(event.button, event.double);
      break;
    case 'mousedown':
      jxa.mouseDown(event.button);
      break;
    case 'mouseup':
      jxa.mouseUp(event.button);
      break;
    case 'scroll':
      jxa.scroll(event.dy);
      break;
    case 'type':
      jxa.typeText(event.text);
      break;
    case 'key':
      jxa.pressKey(event.code, {
        command: event.command,
        control: event.control,
        option: event.option,
        shift: event.shift
      });
      break;
    case 'sys':
      if (event.action === 'volume_up') {
        exec("osascript -e 'set volume output volume (output volume of (get volume settings) + 10)'");
      } else if (event.action === 'volume_down') {
        exec("osascript -e 'set volume output volume (output volume of (get volume settings) - 10)'");
      } else if (event.action === 'mute') {
        exec("osascript -e 'set volume with output muted'");
      } else if (event.action === 'unmute') {
        exec("osascript -e 'set volume without output muted'");
      } else if (event.action === 'lock_screen') {
        // Locks macOS screen
        exec("pmset displaysleepnow");
      }
      break;
  }
}

// Periodically check receiver socket status and broadcast to controllers
setInterval(() => {
  const statusMsg = JSON.stringify({ type: 'status', receiverActive: !!receiverSocket });
  for (const ws of controllerSockets) {
    if (ws.readyState === ws.OPEN) {
      ws.send(statusMsg);
    }
  }
}, 3000);

// Start HTTP server
server.listen(PORT, () => {
  console.log(`\n==================================================`);
  console.log(`🚀 Mac Mini Remote Server is running on port ${PORT}!`);
  console.log(`🔗 Local Receiver Page: ${localReceiverURL}`);
  console.log(`🔗 Phone Controller Page: ${controllerURL}`);
  console.log(`==================================================\n`);

  // Print QR Code in Terminal for scanning
  console.log(`Scan the QR code below with your phone to open the controller page:`);
  qrcodeTerminal.generate(controllerURL, { small: true });

  // Automatically open the audio receiver page in Safari on the Mac mini
  console.log(`Opening audio receiver page on Mac Safari: ${localReceiverURL}`);
  exec(`open -a "Safari" "${localReceiverURL}"`);
});
