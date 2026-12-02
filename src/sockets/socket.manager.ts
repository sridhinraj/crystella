import { Server as SocketIOServer, Socket } from 'socket.io';
import jwt from 'jsonwebtoken';
import { config } from '../config/env';
import prisma from '../config/prisma';

interface AuthenticatedSocket extends Socket {
  userId?: string;
  userName?: string;
  coupleId?: string;
}

export const setupSocketHandlers = (io: SocketIOServer) => {
  // Middleware to authenticate socket connections
  io.use(async (socket: AuthenticatedSocket, next) => {
    try {
      const token =
        socket.handshake.auth?.token ||
        socket.handshake.headers?.authorization?.split(' ')[1] ||
        (socket.handshake.query?.token as string);

      if (!token) {
        return next(new Error('Authentication required for socket'));
      }

      const decoded = jwt.verify(token, config.jwtSecret) as { id: string; email: string };
      const user = await prisma.user.findUnique({
        where: { id: decoded.id },
        select: { id: true, name: true, coupleId: true },
      });

      if (!user) {
        return next(new Error('User not found'));
      }

      socket.userId = user.id;
      socket.userName = user.name;
      socket.coupleId = user.coupleId || undefined;
      next();
    } catch (err) {
      next(new Error('Invalid token'));
    }
  });

  io.on('connection', (socket: AuthenticatedSocket) => {
    const userId = socket.userId;
    let coupleId = socket.coupleId;

    const emitPresenceState = async (room: string) => {
      try {
        const socketsInRoom = await io.in(room).fetchSockets();
        const partnerOnline = socketsInRoom.some(
          (s: any) => s.userId && s.userId !== userId
        );
        socket.emit('presence:state', { partnerOnline });
      } catch (_) {}
    };

    const joinRoom = (targetCoupleId: string) => {
      const room = `space_${targetCoupleId}`;
      // Leave stale couple rooms if user re-paired into a different space
      for (const existingRoom of socket.rooms) {
        if (existingRoom.startsWith('space_') && existingRoom !== room) {
          socket.leave(existingRoom);
        }
      }
      coupleId = targetCoupleId;
      socket.coupleId = targetCoupleId;
      socket.join(room);
      console.log(`[Socket] User ${userId} (${socket.userName}) joined room ${room}`);
      socket.to(room).emit('presence:update', { userId, status: 'online' });
      emitPresenceState(room);
    };

    if (coupleId) {
      joinRoom(coupleId);
    }

    // Explicit room join event from client
    socket.on('join:space', async (data?: { coupleId?: string }) => {
      let targetId = data?.coupleId || coupleId;
      if (!targetId && userId) {
        // Query database in case pairing occurred after socket handshake
        try {
          const user = await prisma.user.findUnique({
            where: { id: userId },
            select: { coupleId: true, name: true },
          });
          if (user?.coupleId) targetId = user.coupleId;
          if (user?.name) socket.userName = user.name;
        } catch (_) {}
      }
      if (targetId) {
        joinRoom(targetId);
        socket.emit('joined:space', { coupleId: targetId });
      }
    });

    // Client lightweight heartbeat
    socket.on('presence:ping', async () => {
      const room = await getRoom();
      if (room) {
        await emitPresenceState(room);
      }
    });

    const getRoom = async (): Promise<string | null> => {
      if (coupleId) {
        const room = `space_${coupleId}`;
        if (!socket.rooms.has(room)) {
          socket.join(room);
        }
        return room;
      }
      if (userId) {
        try {
          const user = await prisma.user.findUnique({
            where: { id: userId },
            select: { coupleId: true, name: true },
          });
          if (user?.name) socket.userName = user.name;
          if (user?.coupleId) {
            joinRoom(user.coupleId);
            return `space_${user.coupleId}`;
          }
        } catch (_) {}
      }
      return null;
    };

    // Drawing real-time stroke relay (completed stroke)
    socket.on('draw:stroke', async (strokeData, ack?: (res: any) => void) => {
      try {
        const room = await getRoom();
        if (room && strokeData && typeof strokeData === 'object') {
          socket.to(room).emit('draw:stroke', {
            senderId: userId,
            ...strokeData,
          });
          if (typeof ack === 'function') {
            ack({ ok: true, strokeId: strokeData.strokeId });
          }
        } else if (typeof ack === 'function') {
          ack({ ok: false });
        }
      } catch (_) {
        if (typeof ack === 'function') ack({ ok: false });
      }
    });

    // Drawing live in-progress stroke streaming relay
    socket.on('draw:stroke_progress', async (strokeData) => {
      try {
        const room = await getRoom();
        if (room && strokeData && typeof strokeData === 'object') {
          socket.to(room).emit('draw:stroke_progress', {
            senderId: userId,
            ...strokeData,
          });
        }
      } catch (_) {}
    });

    socket.on('draw:undo', async (data?: { strokeId?: string }) => {
      try {
        const room = await getRoom();
        if (room) {
          socket.to(room).emit('draw:undo', {
            senderId: userId,
            strokeId: data?.strokeId,
          });
        }
      } catch (_) {}
    });

    socket.on('draw:clear', async (ack?: (res: any) => void) => {
      try {
        const room = await getRoom();
        if (room) {
          socket.to(room).emit('draw:clear', { senderId: userId });
          if (typeof ack === 'function') ack({ ok: true });
        } else if (typeof ack === 'function') {
          ack({ ok: false });
        }
      } catch (_) {
        if (typeof ack === 'function') ack({ ok: false });
      }
    });

    // Canvas state recovery on reconnect or late screen open
    socket.on('draw:sync_request', async (data?: { requestId?: string }) => {
      try {
        const room = await getRoom();
        if (room) {
          socket.to(room).emit('draw:sync_request', {
            senderId: userId,
            requestId: data?.requestId,
          });
        }
      } catch (_) {}
    });

    socket.on('draw:sync_state', async (data?: { strokes?: unknown[]; requestId?: string }) => {
      try {
        const room = await getRoom();
        if (room && data && Array.isArray(data.strokes)) {
          socket.to(room).emit('draw:sync_state', {
            senderId: userId,
            requestId: data.requestId,
            strokes: data.strokes,
          });
        }
      } catch (_) {}
    });

    // Instant love tap / thinking of you nudge
    socket.on('note:tap', async (data, ack?: (res: any) => void) => {
      try {
        const room = await getRoom();
        const eventId = data?.eventId || data?.clientEventId;
        if (room) {
          let senderName = socket.userName || 'Your Partner';
          let streakCount = 1;
          if (userId) {
            try {
              const sender = await prisma.user.findUnique({
                where: { id: userId },
                select: {
                  name: true,
                  coupleSpace: { select: { streakCount: true } },
                },
              });
              if (sender?.name) {
                senderName = sender.name;
                socket.userName = sender.name;
              }
              if (typeof sender?.coupleSpace?.streakCount === 'number') {
                streakCount = sender.coupleSpace.streakCount;
              }
            } catch (_) {}
          }

          const timestamp = new Date().toISOString();
          socket.to(room).emit('note:tap', {
            eventId,
            senderId: userId,
            senderName,
            type: data?.type || 'TAP',
            content: data?.content || 'Sent you love!',
            streakCount,
            timestamp,
            source: 'socket',
          });
          if (typeof ack === 'function') {
            ack({ ok: true, eventId, status: 'SENT', timestamp });
          }
        } else if (typeof ack === 'function') {
          ack({ ok: false, eventId });
        }
      } catch (_) {
        if (typeof ack === 'function') ack({ ok: false });
      }
    });

    // Real-time delivery/read receipts from receiver
    socket.on('note:status', async (data?: { noteIds?: string[]; status?: 'DELIVERED' | 'READ' }) => {
      try {
        const room = await getRoom();
        const noteIds = Array.isArray(data?.noteIds) ? data!.noteIds.slice(0, 50) : [];
        const status = data?.status === 'READ' ? 'READ' : 'DELIVERED';
        if (!room || noteIds.length === 0 || !coupleId || !userId) return;

        const now = new Date();
        await prisma.loveNote.updateMany({
          where: {
            coupleId,
            senderId: { not: userId },
            OR: [{ id: { in: noteIds } }, { clientEventId: { in: noteIds } }],
          },
          data:
            status === 'READ'
              ? { status: 'READ', readAt: now, deliveredAt: now }
              : { status: 'DELIVERED', deliveredAt: now },
        });

        socket.to(room).emit('note:status', {
          noteIds,
          status,
          updatedBy: userId,
          updatedAt: now.toISOString(),
        });
      } catch (_) {}
    });

    // Realtime game actions, quests & widget updates
    socket.on('game:action', async (gameAction) => {
      try {
        const room = await getRoom();
        if (room && gameAction && typeof gameAction === 'object') {
          socket.to(room).emit('game:action', {
            senderId: userId,
            ...gameAction,
          });
        }
      } catch (_) {}
    });

    socket.on('disconnect', () => {
      if (coupleId) {
        socket.to(`space_${coupleId}`).emit('presence:update', { userId, status: 'offline' });
      }
    });
  });
};
