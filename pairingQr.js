import { timingSafeEqual } from 'node:crypto';

export function getPairingQrSvg(activeQr, token, now = Date.now()) {
  if (
    !activeQr ||
    typeof token !== 'string' ||
    typeof activeQr.token !== 'string' ||
    typeof activeQr.svg !== 'string' ||
    activeQr.expiresAt <= now
  ) {
    return null;
  }

  const providedToken = Buffer.from(token);
  const activeToken = Buffer.from(activeQr.token);
  if (providedToken.length !== activeToken.length) {
    return null;
  }

  return timingSafeEqual(providedToken, activeToken) ? activeQr.svg : null;
}
