import express from 'express';
import http from 'http';
import { Server as SocketIOServer } from 'socket.io';
import cors from 'cors';
import { config } from './config/env';
import authRoutes from './routes/auth.routes';
import pairingRoutes from './routes/pairing.routes';
import notesRoutes from './routes/notes.routes';
import drawingRoutes from './routes/drawing.routes';
import { errorHandler } from './middleware/errorHandler';
import { setupSocketHandlers } from './sockets/socket.manager';

export const app = express();
export const server = http.createServer(app);

// Enable CORS for mobile clients & web
app.use(cors({ origin: true, credentials: true }));
app.use(express.json({ limit: '5mb' }));
app.use(express.urlencoded({ extended: true, limit: '5mb' }));

// Health Check
app.get('/health', (req, res) => {
  res.json({ status: 'ok', service: 'Crystella Backend API', timestamp: new Date() });
});

// Public Privacy Policy for Google Play Store
app.get('/privacy-policy', (_req, res) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Crystella Privacy Policy</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; max-width: 760px; margin: 40px auto; padding: 0 20px; line-height: 1.6; color: #1e293b; }
    h1, h2 { color: #0f172a; }
    code { background: #f1f5f9; padding: 2px 6px; border-radius: 4px; }
  </style>
</head>
<body>
  <h1>Privacy Policy for Crystella</h1>
  <p><strong>Effective Date:</strong> December 2026</p>
  <p>Crystella ("we", "our", or "the app") provides a private shared space for couples, including real-time drawing, love nudges, mini-games, couple quests, and a home screen widget.</p>

  <h2>1. Information We Collect</h2>
  <ul>
    <li><strong>Account &amp; Profile Info:</strong> The display name you choose and a random device identifier generated on your device to keep your session paired.</li>
    <li><strong>User-Generated Content:</strong> Love notes, drawings, quest progress, and pairing invite codes shared with your connected partner.</li>
    <li><strong>Device &amp; Network Permissions:</strong> Notification permission (to alert you of partner messages/drawings) and optional Nearby Devices / Wi-Fi permissions (only used when you choose to discover and connect to a partner's device on the same Wi-Fi network).</li>
    <li><strong>Advertising Data (Google AdMob):</strong> Crystella uses Google AdMob to display Banner, Interstitial, and Rewarded ads. AdMob may collect device advertising identifiers and usage/diagnostic signals in accordance with <a href="https://policies.google.com/privacy" target="_blank" rel="noopener">Google's Privacy Policy</a>.</li>
  </ul>

  <h2>2. How We Use Your Information</h2>
  <ul>
    <li>To pair your device with your partner's device and synchronize drawings, notes, quests, games, and home screen widget updates in real time.</li>
    <li>To deliver love alerts and display relevant ads via Google AdMob.</li>
  </ul>

  <h2>3. Data Security &amp; Retention</h2>
  <p>All network communication between Crystella and our servers uses encrypted HTTPS / WSS connections. We do not sell your personal messages or drawings to third parties.</p>

  <h2>4. Data Deletion &amp; Your Choices</h2>
  <p>You can disconnect and clear your session anytime using <strong>Unpair Space</strong> or <strong>Sign Out</strong> inside the app, or uninstall the app. To request manual deletion of any server-stored data, contact us at your developer support email listed on the Google Play Store page.</p>

  <h2>5. Children's Privacy</h2>
  <p>Crystella is not directed to children under the age of 13, and we do not knowingly collect personal information from children under 13.</p>

  <h2>6. Changes to This Policy</h2>
  <p>We may update this Privacy Policy from time to time. Updates will be posted on this page with a revised effective date.</p>
</body>
</html>`);
});

// Public Terms of Service for Google Play Store
app.get('/terms', (_req, res) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Crystella Terms of Service</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; max-width: 760px; margin: 40px auto; padding: 0 20px; line-height: 1.6; color: #1e293b; }
    h1, h2 { color: #0f172a; }
  </style>
</head>
<body>
  <h1>Terms of Service for Crystella</h1>
  <p><strong>Effective Date:</strong> December 2026</p>
  <p>By downloading or using Crystella, you agree to these Terms of Service.</p>

  <h2>1. Use of the App</h2>
  <p>Crystella is a private couples communication and shared activity app intended for users aged 13 and older. You are responsible for the content you draw, write, or share with your paired partner.</p>

  <h2>2. Acceptable Conduct</h2>
  <p>You agree not to misuse the service, attempt unauthorized access to other users' couple spaces, automate spam requests, or share unlawful or abusive content.</p>

  <h2>3. Advertisements</h2>
  <p>Crystella is free to use and displays third-party advertisements served by Google AdMob. Interacting with external ad links is governed by the respective advertiser's terms and privacy policies.</p>

  <h2>4. Service Availability &amp; Disconnection</h2>
  <p>You may unpair or sign out of your space at any time from within the app. We strive to keep real-time sync reliable, though uninterrupted uptime is not guaranteed.</p>

  <h2>5. Disclaimer &amp; Liability</h2>
  <p>Crystella is provided "as is" without warranties of any kind. To the maximum extent permitted by law, we are not liable for indirect or incidental damages arising from use of the app.</p>

  <h2>6. Contact &amp; Updates</h2>
  <p>We may update these terms periodically on this page. For questions or support, contact the developer email listed on the Crystella Google Play Store page.</p>
</body>
</html>`);
});

// API Routes (mounted at both /api/* and /* for universal client compatibility)
app.use('/api/auth', authRoutes);
app.use('/auth', authRoutes);

app.use('/api/pairing', pairingRoutes);
app.use('/pairing', pairingRoutes);

app.use('/api/notes', notesRoutes);
app.use('/notes', notesRoutes);

app.use('/api/drawings', drawingRoutes);
app.use('/drawings', drawingRoutes);

// Error Handling Middleware
app.use(errorHandler);

// Realtime WebSockets (10MB buffer for drawings, fast keepalive for mobile networks)
export const io = new SocketIOServer(server, {
  cors: { origin: '*', methods: ['GET', 'POST'] },
  maxHttpBufferSize: 1e7,
  pingInterval: 15000,
  pingTimeout: 10000,
  allowEIO3: true,
});
setupSocketHandlers(io);

if (process.env.NODE_ENV !== 'test') {
  server.listen(config.port, () => {
    console.log(`✨ Crystella Server listening on port ${config.port} (${config.nodeEnv})`);
  });
}
