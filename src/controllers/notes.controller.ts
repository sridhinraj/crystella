import { Response } from 'express';
import { z } from 'zod';
import prisma from '../config/prisma';
import { AuthRequest } from '../middleware/auth';
import { io } from '../server';

const sendNoteSchema = z.object({
  type: z.enum(['HEARTBEAT', 'HUG', 'SPARKLE', 'NIGHT', 'MORNING', 'TAP', 'TEXT']),
  content: z.string().min(1).max(280),
  clientEventId: z.string().optional(),
});

const ackNoteSchema = z.object({
  noteIds: z.array(z.string().min(1)).min(1).max(50),
  status: z.enum(['DELIVERED', 'READ']),
});

export const sendNote = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const userId = req.user!.id;
    const parsed = sendNoteSchema.safeParse(req.body);

    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid note payload', details: parsed.error.format() });
      return;
    }

    const { type, content, clientEventId } = parsed.data;

    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, name: true, coupleId: true },
    });

    if (!user || !user.coupleId) {
      res.status(400).json({ error: 'You must be in an active couple space to send nudges' });
      return;
    }

    const coupleId = user.coupleId;

    if (clientEventId) {
      const existing = await prisma.loveNote.findUnique({
        where: { clientEventId },
      });
      if (existing && existing.coupleId === coupleId && existing.senderId === userId) {
        res.status(200).json({
          message: 'Love nudge already persisted',
          note: existing,
          deduplicated: true,
        });
        return;
      }
    }

    // Save to database
    const note = await prisma.loveNote.create({
      data: {
        coupleId,
        senderId: userId,
        type,
        content,
        clientEventId: clientEventId || null,
        status: 'SENT',
      },
    });

    // Update couple's latest widget cache
    const updatedSpace = await prisma.coupleSpace.update({
      where: { id: coupleId },
      data: {
        latestWidgetType: 'NOTE',
        latestWidgetContent: content,
        latestWidgetSender: user.name,
        latestWidgetTimestamp: new Date(),
      },
      select: { streakCount: true },
    });

    // Broadcast over Socket.IO as well so REST fallback also delivers real-time popups
    const room = `space_${coupleId}`;
    io.to(room).emit('note:tap', {
      eventId: clientEventId || note.id,
      noteId: note.id,
      senderId: userId,
      senderName: user.name,
      type,
      content,
      streakCount: updatedSpace.streakCount,
      timestamp: note.createdAt.toISOString(),
      source: 'rest',
    });

    res.status(201).json({
      message: 'Love nudge sent successfully',
      note,
    });
  } catch (error) {
    console.error('sendNote error:', error);
    res.status(500).json({ error: 'Failed to send love note' });
  }
};

export const ackNoteStatus = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const userId = req.user!.id;
    const parsed = ackNoteSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid ack payload' });
      return;
    }

    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { coupleId: true },
    });
    if (!user?.coupleId) {
      res.status(400).json({ error: 'No couple space found' });
      return;
    }

    const { noteIds, status } = parsed.data;
    const now = new Date();
    const updateData =
      status === 'READ'
        ? { status: 'READ', readAt: now, deliveredAt: now }
        : { status: 'DELIVERED', deliveredAt: now };

    const result = await prisma.loveNote.updateMany({
      where: {
        coupleId: user.coupleId,
        senderId: { not: userId },
        OR: [{ id: { in: noteIds } }, { clientEventId: { in: noteIds } }],
      },
      data: updateData,
    });

    io.to(`space_${user.coupleId}`).emit('note:status', {
      noteIds,
      status,
      updatedBy: userId,
      updatedAt: now.toISOString(),
    });

    res.json({ updated: result.count, status });
  } catch (error) {
    console.error('ackNoteStatus error:', error);
    res.status(500).json({ error: 'Failed to update note status' });
  }
};

export const getRecentNotes = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const userId = req.user!.id;
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { coupleId: true },
    });

    if (!user?.coupleId) {
      res.status(400).json({ error: 'No couple space found' });
      return;
    }

    const notes = await prisma.loveNote.findMany({
      where: { coupleId: user.coupleId },
      orderBy: { createdAt: 'desc' },
      take: 20,
      include: {
        sender: {
          select: { id: true, name: true, avatarUrl: true },
        },
      },
    });

    res.json({ notes });
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch notes history' });
  }
};
