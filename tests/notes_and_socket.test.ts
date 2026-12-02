import request from 'supertest';
import io from 'socket.io-client';
import express from 'express';
import { app, server } from '../src/server';
import prisma from '../src/config/prisma';
import { createRateLimiter } from '../src/middleware/rateLimit';
import { AddressInfo } from 'net';

describe('Realtime Socket.IO, Security & Concurrency Tests', () => {
  let token1: string;
  let token2: string;
  let token3: string;
  let user1Id: string;
  let coupleId: string;
  let inviteCode: string;
  let serverUrl: string;

  beforeAll(async () => {
    await prisma.loveNote.deleteMany();
    await prisma.drawing.deleteMany();
    await prisma.questProgress.deleteMany();
    await prisma.memory.deleteMany();
    await prisma.coupleBadge.deleteMany();
    await prisma.gameSession.deleteMany();
    await prisma.user.deleteMany();
    await prisma.coupleSpace.deleteMany();

    const u1 = await request(app).post('/api/auth/register').send({
      email: 'live1@crystella.love',
      password: 'password123',
      name: 'LiveOne',
    });
    token1 = u1.body.token;
    user1Id = u1.body.user.id;

    const u2 = await request(app).post('/api/auth/register').send({
      email: 'live2@crystella.love',
      password: 'password123',
      name: 'LiveTwo',
    });
    token2 = u2.body.token;

    const u3 = await request(app).post('/api/auth/register').send({
      email: 'live3@crystella.love',
      password: 'password123',
      name: 'LiveThree',
    });
    token3 = u3.body.token;

    const codeRes = await request(app)
      .post('/api/pairing/generate-code')
      .set('Authorization', `Bearer ${token1}`);
    inviteCode = codeRes.body.inviteCode;

    // Concurrent join check: User 2 and User 3 race on the exact same invite code
    const [join2, join3] = await Promise.all([
      request(app)
        .post('/api/pairing/join')
        .set('Authorization', `Bearer ${token2}`)
        .send({ code: inviteCode }),
      request(app)
        .post('/api/pairing/join')
        .set('Authorization', `Bearer ${token3}`)
        .send({ code: inviteCode }),
    ]);

    const statuses = [join2.status, join3.status].sort();
    expect(statuses[0]).toBe(200);
    expect([404, 409]).toContain(statuses[1]);

    const statusRes = await request(app)
      .get('/api/pairing/status')
      .set('Authorization', `Bearer ${token1}`);
    coupleId = statusRes.body.coupleSpace.id;

    // Ensure token2 belongs to the winning partner for socket test
    if (join3.status === 200) {
      token2 = token3;
    }

    await new Promise<void>((resolve) => {
      if (server.listening) {
        const addr = server.address() as AddressInfo;
        serverUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      } else {
        server.listen(0, () => {
          const addr = server.address() as AddressInfo;
          serverUrl = `http://127.0.0.1:${addr.port}`;
          resolve();
        });
      }
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await prisma.loveNote.deleteMany();
    await prisma.drawing.deleteMany();
    await prisma.questProgress.deleteMany();
    await prisma.memory.deleteMany();
    await prisma.coupleBadge.deleteMany();
    await prisma.gameSession.deleteMany();
    await prisma.user.deleteMany();
    await prisma.coupleSpace.deleteMany();
    await prisma.$disconnect();
  });

  it('should return 401 when accessing protected routes without token and 403 for invalid token', async () => {
    const noAuth = await request(app).get('/api/pairing/status');
    expect(noAuth.status).toBe(401);

    const badAuth = await request(app)
      .get('/api/pairing/status')
      .set('Authorization', 'Bearer invalid.jwt.token');
    expect(badAuth.status).toBe(403);
  });

  it('should return 400 for invalid socialLogin email or malformed updateDates', async () => {
    const badSocial = await request(app)
      .post('/api/auth/social')
      .send({ provider: 'direct', email: 'not-an-email', name: 'Test' });
    expect(badSocial.status).toBe(400);

    const badDate = await request(app)
      .patch('/api/pairing/dates')
      .set('Authorization', `Bearer ${token1}`)
      .send({ targetMeetDate: 'not-a-valid-date' });
    expect(badDate.status).toBe(400);
  });

  it('should enforce rate limiting and return 429 when exceeded', async () => {
    const testApp = express();
    testApp.post('/limited', createRateLimiter({ windowMs: 60000, max: 2 }), (_req, res) => {
      res.json({ ok: true });
    });

    expect((await request(testApp).post('/limited')).status).toBe(200);
    expect((await request(testApp).post('/limited')).status).toBe(200);
    const blocked = await request(testApp).post('/limited');
    expect(blocked.status).toBe(429);
  });

  it('should connect both sockets, exchange live strokes, and emit note:tap on REST fallback', async () => {
    const s1 = io(serverUrl, {
      auth: { token: token1 },
      transports: ['polling', 'websocket'],
    });
    const s2 = io(serverUrl, {
      auth: { token: token2 },
      transports: ['polling', 'websocket'],
    });

    await new Promise<void>((resolve) => {
      let count = 0;
      const done = () => {
        count++;
        if (count === 2) resolve();
      };
      s1.on('connect', done);
      s2.on('connect', done);
    });

    s1.emit('join:space', { coupleId });
    s2.emit('join:space', { coupleId });

    await new Promise((r) => setTimeout(r, 150));

    const strokeReceived = new Promise<any>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('draw:stroke timeout')), 3000);
      s2.on('draw:stroke', (data) => {
        clearTimeout(timer);
        resolve(data);
      });
    });

    s1.emit('draw:stroke', {
      points: [{ x: 0.25, y: 0.5 }],
      color: 0xffff4d6d,
      strokeWidth: 5,
      normalized: true,
    });

    const strokePayload = await strokeReceived;
    expect(strokePayload.senderId).toBe(user1Id);
    expect(strokePayload.normalized).toBe(true);

    const noteReceived = new Promise<any>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('note:tap REST timeout')), 3000);
      s2.on('note:tap', (data) => {
        if (data.source === 'rest') {
          clearTimeout(timer);
          resolve(data);
        }
      });
    });

    const restRes = await request(app)
      .post('/api/notes/send')
      .set('Authorization', `Bearer ${token1}`)
      .send({
        type: 'HEARTBEAT',
        content: 'Love pulse via REST!',
        clientEventId: 'evt_123',
      });

    expect(restRes.status).toBe(201);
    const notePayload = await noteReceived;
    expect(notePayload.eventId).toBe('evt_123');
    expect(notePayload.senderId).toBe(user1Id);
    expect(notePayload.type).toBe('HEARTBEAT');
    expect(notePayload.senderName).toBe('LiveOne');

    // Duplicate clientEventId submission must deduplicate idempotently
    const dupRes = await request(app)
      .post('/api/notes/send')
      .set('Authorization', `Bearer ${token1}`)
      .send({
        type: 'HEARTBEAT',
        content: 'Love pulse via REST!',
        clientEventId: 'evt_123',
      });
    expect(dupRes.status).toBe(200);
    expect(dupRes.body.deduplicated).toBe(true);
    expect(dupRes.body.note.id).toBe(restRes.body.note.id);

    // Receiver delivery/read ack broadcasts note:status
    const statusPromise = new Promise<any>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('note:status timeout')), 3000);
      s1.on('note:status', (d) => {
        clearTimeout(timer);
        resolve(d);
      });
    });

    const ackRes = await request(app)
      .post('/api/notes/ack')
      .set('Authorization', `Bearer ${token2}`)
      .send({ noteIds: ['evt_123'], status: 'READ' });
    expect(ackRes.status).toBe(200);
    expect(ackRes.body.updated).toBe(1);
    const statusEvt = await statusPromise;
    expect(statusEvt.status).toBe('READ');

    // Socket ACK for note:tap and targeted draw:undo
    const socketAck = await new Promise<any>((resolve) => {
      s1.emit('note:tap', { eventId: 'sock_evt_1', type: 'HUG', content: 'Hug!' }, (res: any) => resolve(res));
    });
    expect(socketAck.ok).toBe(true);
    expect(socketAck.status).toBe('SENT');

    const undoReceived = new Promise<any>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('draw:undo timeout')), 3000);
      s2.on('draw:undo', (d) => {
        clearTimeout(timer);
        resolve(d);
      });
    });
    s1.emit('draw:undo', { strokeId: 'stroke_99' });
    const undoPayload = await undoReceived;
    expect(undoPayload.strokeId).toBe('stroke_99');

    s1.disconnect();
    s2.disconnect();
  });
});
