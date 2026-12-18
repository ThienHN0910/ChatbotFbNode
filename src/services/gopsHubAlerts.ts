import { createHash, timingSafeEqual } from 'node:crypto';
import type { RequestHandler } from 'express';
import type { FacebookWebhookPayload } from '../types.js';

const messagingWindowMs = 24 * 60 * 60 * 1000;
const retentionMs = 7 * messagingWindowMs;
const messageTextLimit = 2000;
const labels = {
  info: 'Thông báo',
  warning: 'Cảnh báo',
  critical: 'Cảnh báo khẩn'
} as const;

interface AlertStore {
  latestGopsInteraction(psid: string): Promise<Date | null>;
  recordGopsInteraction(psid: string, at: Date): Promise<void>;
  claimGopsAlert(eventId: string, expiresAt: Date): Promise<boolean>;
}

interface AlertPayload {
  eventId: string;
  type: keyof typeof labels;
  url: string;
  title?: string;
  message?: string;
}

export function createGopsHubAlerts(
  config: { sharedSecret: string; ownerPsid: string; pageId: string },
  store: AlertStore,
  send: (psid: string, text: string) => Promise<void>,
  clock: () => number = Date.now
) {
  const { sharedSecret, ownerPsid, pageId } = config;
  const enabled = sharedSecret.length >= 32 && !/\s/.test(sharedSecret)
    && /^\d+$/.test(ownerPsid) && /^\d+$/.test(pageId);
  const expectedAuthorization = hash('Bearer ' + sharedSecret);

  const receiveAlert: RequestHandler = async (req, res) => {
    if (!enabled) {
      res.status(404).json({ status: 'disabled' });
      return;
    }
    if (!timingSafeEqual(hash(req.get('authorization') ?? ''), expectedAuthorization)) {
      res.status(401).json({ status: 'unauthorized' });
      return;
    }

    const alert = parseAlert(req.body);
    if (!alert) {
      res.status(400).json({ status: 'invalid_alert' });
      return;
    }

    try {
      const lastInteraction = await store.latestGopsInteraction(ownerPsid);
      const now = clock();
      if (!lastInteraction || lastInteraction.getTime() + messagingWindowMs <= now) {
        console.info('GOpsHub Messenger alert', { eventId: alert.eventId, outcome: 'outside_window' });
        res.json({ status: 'outside_window' });
        return;
      }
      const claimed = await store.claimGopsAlert(alert.eventId, new Date(now + retentionMs));
      if (!claimed) {
        console.info('GOpsHub Messenger alert', { eventId: alert.eventId, outcome: 'duplicate' });
        res.json({ status: 'duplicate' });
        return;
      }

      await send(ownerPsid, formatAlert(alert));
      console.info('GOpsHub Messenger alert', { eventId: alert.eventId, outcome: 'sent' });
      res.json({ status: 'sent' });
    } catch {
      console.warn('GOpsHub Messenger alert', { eventId: alert.eventId, outcome: 'delivery_failed' });
      res.status(502).json({ status: 'delivery_failed' });
    }
  };

  async function recordInteraction(payload: FacebookWebhookPayload): Promise<void> {
    if (!enabled) return;
    const now = clock();
    let latest = 0;
    for (const entry of payload.entry ?? []) {
      if (entry.id !== pageId) continue;
      for (const event of entry.messaging ?? []) {
        const timestamp = event.timestamp;
        if (event.sender?.id === ownerPsid && event.recipient?.id === pageId
          && event.message?.mid && !event.message.is_echo && typeof timestamp === 'number'
          && timestamp > Math.max(latest, now - messagingWindowMs) && timestamp <= now) {
          latest = timestamp;
        }
      }
    }
    if (latest) await store.recordGopsInteraction(ownerPsid, new Date(latest));
  }

  return { receiveAlert, recordInteraction };
}

function hash(value: string) {
  return createHash('sha256').update(value).digest();
}

function formatAlert(alert: AlertPayload): string {
  const title = alert.title?.trim().replace(/\s+/gu, ' ') || labels[alert.type];
  const heading = shorten('GOpsHub · ' + title, 256);
  const message = alert.message?.trim();
  if (!message) return heading + '\n' + alert.url;

  const header = heading + '\n\n';
  const footer = '\n\n' + alert.url;
  return header + shorten(message, messageTextLimit - header.length - footer.length) + footer;
}

function shorten(value: string, limit: number): string {
  if (value.length <= limit) return value;

  const end = limit - 1;
  const last = value.charCodeAt(end - 1);
  const safeEnd = last >= 0xd800 && last <= 0xdbff ? end - 1 : end;
  return value.slice(0, safeEnd).trimEnd() + '…';
}

function parseAlert(body: unknown): AlertPayload | null {
  if (typeof body !== 'object' || body === null) return null;
  const { eventId, type, url, title, message } = body as Record<string, unknown>;
  const fieldCount = Object.keys(body).length;
  const hasDetails = typeof title === 'string' && typeof message === 'string';
  if (fieldCount !== 3 && (fieldCount !== 5 || !hasDetails)) return null;
  if (typeof eventId !== 'string' || !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(eventId)
    || typeof type !== 'string' || !Object.hasOwn(labels, type)
    || typeof url !== 'string' || url.length > 300) return null;
  try {
    const link = new URL(url);
    if (link.protocol !== 'https:' || link.username || link.password || link.search || link.hash
      || link.pathname !== '/dashboard') return null;
    return {
      eventId: eventId.toLowerCase(),
      type: type as keyof typeof labels,
      url: link.href,
      ...(hasDetails ? { title, message } : {})
    };
  } catch {
    return null;
  }
}
