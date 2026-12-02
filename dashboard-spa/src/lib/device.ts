/**
 * "Chrome on Windows", "Safari on iPhone": a name a person recognises in the
 * list of subscribed devices, read from a user-agent string. Empty when the
 * string says nothing useful.
 */
export function describeUserAgent(ua: string, touchPoints = 0): string {
  if (!ua) return '';
  const browser = /Edg(e|A|iOS)?\//.test(ua)
    ? 'Edge'
    : /OPR\/|Opera/.test(ua)
      ? 'Opera'
      : /SamsungBrowser\//.test(ua)
        ? 'Samsung Internet'
        : /Firefox\/|FxiOS\//.test(ua)
          ? 'Firefox'
          : /Chrome\/|CriOS\//.test(ua)
            ? 'Chrome'
            : /Safari\//.test(ua)
              ? 'Safari'
              : '';
  const platform = /iPhone/.test(ua)
    ? 'iPhone'
    : /iPad/.test(ua) || (/Macintosh/.test(ua) && touchPoints > 1)
      ? 'iPad'
      : /Android/.test(ua)
        ? 'Android'
        : /Windows/.test(ua)
          ? 'Windows'
          : /Macintosh|Mac OS X/.test(ua)
            ? 'Mac'
            : /CrOS/.test(ua)
              ? 'ChromeOS'
              : /Linux/.test(ua)
                ? 'Linux'
                : '';
  if (browser && platform) return `${browser} on ${platform}`;
  return browser || platform;
}

/** The label this browser registers itself under when it subscribes to push. */
export function thisDeviceLabel(): string {
  return describeUserAgent(navigator.userAgent, navigator.maxTouchPoints) || 'Unknown device';
}

/**
 * The name to show for a stored subscription. Older rows carry the first 60
 * characters of a user-agent string as their label: those are read again as a
 * user agent instead of being shown as they are.
 */
export function subscriptionLabel(deviceLabel: string | null, userAgent: string | null): string {
  if (deviceLabel && !/^Mozilla\//.test(deviceLabel)) return deviceLabel;
  return describeUserAgent(userAgent ?? deviceLabel ?? '') || 'Unknown device';
}
