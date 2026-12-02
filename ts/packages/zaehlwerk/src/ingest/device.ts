import type { Device } from './types.js';

/** Coarse device class from the user agent; no browser versions kept. */
export function classifyDevice(userAgent: string | undefined): Device {
  const ua = userAgent ?? '';
  if (/iPad|Tablet|Kindle|Silk/i.test(ua)) return 'tablet';
  if (/Windows Phone/i.test(ua)) return 'mobile';
  if (/Android/i.test(ua)) return /Mobile/i.test(ua) ? 'mobile' : 'tablet';
  if (/Mobi|iPhone|iPod|Windows Phone/i.test(ua)) return 'mobile';
  return 'desktop';
}
