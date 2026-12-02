import { Response } from 'express';
import { z } from 'zod';
import prisma from '../config/prisma';
import { config } from '../config/env';
import { AuthRequest } from '../middleware/auth';
import { io } from '../server';

function generateRandom6Code(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // No ambiguous characters like 0/O, 1/I
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return code;
}

export const generateCode = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const userId = req.user!.id;
    const user = await prisma.user.findUnique({
      where: { id: userId },
      include: { coupleSpace: { include: { users: true } } },
    });

    if (!user) {
      res.status(404).json({ error: 'User not found' });
      return;
    }

    if (user.coupleSpace && user.coupleSpace.status === 'ACTIVE') {
      res.status(400).json({
        error: 'You are already paired in an active couple space.',
        coupleSpace: user.coupleSpace,
      });
      return;
    }

    let code = generateRandom6Code();
    let existing = await prisma.coupleSpace.findUnique({ where: { inviteCode: code } });
    while (existing) {
      code = generateRandom6Code();
      existing = await prisma.coupleSpace.findUnique({ where: { inviteCode: code } });
    }

    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000); // 24 hours

    let coupleSpace;
    if (user.coupleSpace && user.coupleSpace.status === 'PENDING') {
      coupleSpace = await prisma.coupleSpace.update({
        where: { id: user.coupleSpace.id },
        data: {
          inviteCode: code,
          codeExpiresAt: expiresAt,
        },
      });
    } else {
      coupleSpace = await prisma.coupleSpace.create({
        data: {
          inviteCode: code,
          codeExpiresAt: expiresAt,
          status: 'PENDING',
          users: {
            connect: { id: userId },
          },
        },
      });
    }

    res.json({
      message: 'Invite code generated successfully',
      inviteCode: code,
      expiresAt,
      coupleSpaceId: coupleSpace.id,
    });
  } catch (error) {
    console.error('generateCode error:', error);
    res.status(500).json({ error: 'Failed to generate invite code' });
  }
};

const joinCodeSchema = z.object({
  code: z.string().min(6).max(6).transform((val) => val.toUpperCase().trim()),
});

class PairingConflictError extends Error {
  statusCode: number;
  constructor(statusCode: number, message: string) {
    super(message);
    this.statusCode = statusCode;
  }
}

export const joinWithCode = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const userId = req.user!.id;
    const parsed = joinCodeSchema.safeParse(req.body);

    if (!parsed.success) {
      res.status(400).json({ error: 'Valid 6-character invite code is required' });
      return;
    }

    const { code } = parsed.data;

    // Atomic transaction prevents race conditions where 2 partners could join a single code simultaneously
    const updatedSpace = await prisma.$transaction(async (tx) => {
      const user = await tx.user.findUnique({
        where: { id: userId },
        include: { coupleSpace: true },
      });

      if (!user) {
        throw new PairingConflictError(404, 'User not found');
      }

      if (user.coupleSpace && user.coupleSpace.status === 'ACTIVE') {
        throw new PairingConflictError(400, 'You are already paired in an active couple space.');
      }

      const space = await tx.coupleSpace.findUnique({
        where: { inviteCode: code },
        include: { users: true },
      });

      if (!space) {
        throw new PairingConflictError(404, 'Invalid invite code or space does not exist.');
      }

      if (space.codeExpiresAt && space.codeExpiresAt < new Date()) {
        throw new PairingConflictError(400, 'This invite code has expired. Ask your partner to generate a new one.');
      }

      if (space.users.some((u) => u.id === userId)) {
        throw new PairingConflictError(400, 'You cannot pair with yourself using your own code.');
      }

      if (space.users.length >= 2) {
        throw new PairingConflictError(409, 'This space already has 2 partners paired.');
      }

      // Clean up orphaned pending space if user created one previously
      if (user.coupleSpace && user.coupleSpace.status === 'PENDING') {
        await tx.user.update({
          where: { id: userId },
          data: { coupleId: null },
        });
        const pendingUsersCount = await tx.user.count({ where: { coupleId: user.coupleSpace.id } });
        if (pendingUsersCount === 0) {
          await tx.coupleSpace.delete({ where: { id: user.coupleSpace.id } });
        }
      }

      return tx.coupleSpace.update({
        where: { id: space.id },
        data: {
          status: 'ACTIVE',
          inviteCode: null,
          codeExpiresAt: null,
          users: {
            connect: { id: userId },
          },
        },
        include: {
          users: {
            select: { id: true, name: true, email: true, avatarUrl: true, lastActiveAt: true },
          },
        },
      });
    });

    io.to(`space_${updatedSpace.id}`).emit('space:paired', {
      coupleSpace: updatedSpace,
    });

    res.json({
      message: 'Successfully paired! Welcome to your shared space.',
      coupleSpace: updatedSpace,
    });
  } catch (error) {
    if (error instanceof PairingConflictError) {
      res.status(error.statusCode).json({ error: error.message });
      return;
    }
    console.error('joinWithCode error:', error);
    res.status(500).json({ error: 'Failed to pair with invite code' });
  }
};

export const simulatePartnerJoin = async (req: AuthRequest, res: Response): Promise<void> => {
  if (config.nodeEnv === 'production') {
    res.status(403).json({ error: 'Demo partner simulation is disabled in production' });
    return;
  }

  try {
    const userId = req.user!.id;
    const user = await prisma.user.findUnique({
      where: { id: userId },
      include: { coupleSpace: true },
    });

    if (!user) {
      res.status(404).json({ error: 'User not found' });
      return;
    }

    let spaceId = user.coupleSpace?.id;
    if (!spaceId) {
      const newSpace = await prisma.coupleSpace.create({
        data: {
          status: 'PENDING',
          users: { connect: { id: userId } },
        },
      });
      spaceId = newSpace.id;
    }

    let demoPartner = await prisma.user.findUnique({
      where: { email: 'aria@crystella.love' },
    });

    if (!demoPartner) {
      demoPartner = await prisma.user.create({
        data: {
          email: 'aria@crystella.love',
          name: 'Aria 🌸',
          passwordHash: 'demopartnerhash',
          timezone: 'UTC',
        },
      });
    }

    const activeSpace = await prisma.coupleSpace.update({
      where: { id: spaceId },
      data: {
        status: 'ACTIVE',
        inviteCode: null,
        codeExpiresAt: null,
        users: {
          set: [{ id: userId }, { id: demoPartner.id }],
        },
      },
      include: {
        users: {
          select: { id: true, name: true, email: true, avatarUrl: true, lastActiveAt: true },
        },
      },
    });

    res.json({
      message: 'Demo partner Aria 🌸 connected! Your space is now active.',
      coupleSpace: activeSpace,
      partner: demoPartner,
    });
  } catch (error) {
    console.error('simulatePartnerJoin error:', error);
    res.status(500).json({ error: 'Failed to simulate partner join' });
  }
};

export const getPairingStatus = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const userId = req.user!.id;
    const user = await prisma.user.findUnique({
      where: { id: userId },
      include: {
        coupleSpace: {
          include: {
            users: {
              select: { id: true, name: true, email: true, avatarUrl: true, lastActiveAt: true },
            },
          },
        },
      },
    });

    if (!user) {
      res.status(404).json({ error: 'User not found' });
      return;
    }

    if (!user.coupleSpace) {
      res.json({ status: 'UNPAIRED', coupleSpace: null, partner: null });
      return;
    }

    const partner = user.coupleSpace.users.find((u) => u.id !== userId) || null;

    res.json({
      status: user.coupleSpace.status,
      coupleSpace: user.coupleSpace,
      partner,
      isPending: user.coupleSpace.status === 'PENDING',
      inviteCode: user.coupleSpace.inviteCode,
      codeExpiresAt: user.coupleSpace.codeExpiresAt,
    });
  } catch (error) {
    console.error('getPairingStatus error:', error);
    res.status(500).json({ error: 'Failed to fetch pairing status' });
  }
};

/**
 * Lightweight widget status check that skips returning heavy base64 image content
 * when the client already holds the latest `latestWidgetTimestamp`.
 */
export const getWidgetStatus = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const userId = req.user!.id;
    const sinceParam = typeof req.query.since === 'string' ? req.query.since : undefined;

    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: {
        coupleSpace: {
          select: {
            id: true,
            status: true,
            streakCount: true,
            latestWidgetType: true,
            latestWidgetSender: true,
            latestWidgetTimestamp: true,
            latestWidgetContent: true,
          },
        },
      },
    });

    const space = user?.coupleSpace;
    if (!space) {
      res.json({ status: 'UNPAIRED', unchanged: true, coupleSpace: null });
      return;
    }

    const latestTs = space.latestWidgetTimestamp?.toISOString() ?? '';
    const unchanged = Boolean(sinceParam && latestTs && sinceParam === latestTs);

    res.json({
      status: space.status,
      unchanged,
      coupleSpace: {
        id: space.id,
        status: space.status,
        streakCount: space.streakCount,
        latestWidgetType: space.latestWidgetType,
        latestWidgetSender: space.latestWidgetSender,
        latestWidgetTimestamp: latestTs,
        ...(unchanged ? {} : { latestWidgetContent: space.latestWidgetContent }),
      },
    });
  } catch (error) {
    console.error('getWidgetStatus error:', error);
    res.status(500).json({ error: 'Failed to fetch widget status' });
  }
};

const updateDatesSchema = z.object({
  anniversaryDate: z
    .string()
    .refine((val) => !isNaN(Date.parse(val)), 'Invalid anniversaryDate')
    .optional(),
  targetMeetDate: z
    .string()
    .refine((val) => !isNaN(Date.parse(val)), 'Invalid targetMeetDate')
    .optional(),
});

export const updateDates = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const parsed = updateDatesSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid date format', details: parsed.error.format() });
      return;
    }

    const user = await prisma.user.findUnique({
      where: { id: req.user!.id },
      select: { coupleId: true },
    });

    if (!user?.coupleId) {
      res.status(400).json({ error: 'You are not connected to a couple space' });
      return;
    }

    const { anniversaryDate, targetMeetDate } = parsed.data;

    const updated = await prisma.coupleSpace.update({
      where: { id: user.coupleId },
      data: {
        ...(anniversaryDate && { anniversaryDate: new Date(anniversaryDate) }),
        ...(targetMeetDate && { targetMeetDate: new Date(targetMeetDate) }),
      },
    });

    res.json({ message: 'Dates updated successfully', coupleSpace: updated });
  } catch (error) {
    res.status(500).json({ error: 'Failed to update couple dates' });
  }
};

export const unpair = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const userId = req.user!.id;
    const user = await prisma.user.findUnique({
      where: { id: userId },
      include: { coupleSpace: true },
    });

    if (!user || !user.coupleSpace) {
      res.json({ message: 'Space already unpaired.' });
      return;
    }

    const spaceId = user.coupleSpace.id;

    await prisma.$transaction([
      prisma.user.updateMany({
        where: { coupleId: spaceId },
        data: { coupleId: null },
      }),
      prisma.coupleSpace.update({
        where: { id: spaceId },
        data: { status: 'UNPAIRED' },
      }),
    ]);

    io.to(`space_${spaceId}`).emit('space:unpaired', { spaceId });

    res.json({ message: 'Successfully unpaired space. You can pair again whenever you wish.' });
  } catch (error) {
    console.error('unpair error:', error);
    res.status(500).json({ error: 'Failed to unpair space' });
  }
};
